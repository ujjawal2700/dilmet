/**
 * AI Companion Service
 * @purpose: Generate and deliver messages from AI companion accounts (User.isAiCompanion).
 * AI companions are always labelled as AI in the app, never claim to be human,
 * and never ask users to spend coins.
 */

import User from '../../models/User.js';
import Chat from '../../models/Chat.js';
import Message from '../../models/Message.js';
import AiPersona from '../../models/AiPersona.js';
import AiReplyJob from '../../models/AiReplyJob.js';
import AppSettings from '../../models/AppSettings.js';
import logger from '../../utils/logger.js';
import { validateMessageContent } from '../../utils/contentModeration.js';
import { emitNewMessage } from '../../socket/chatHandlers.js';
import chatNotificationService from '../notification/chatNotification.service.js';
import { generateText, isAnyAiConfigured } from './geminiClient.js';
import { getConversationStyle, styleForLevel, buildSystemInstruction, cleanGeneratedReply, formatChatReply } from './conversationStyle.js';
import smartReplyEngine from './smartReplyEngine.js';
import aiAvailability from './aiAvailabilityService.js';

const HISTORY_LIMIT = 20;
const OPENER_MIN_GAP_MS = 2 * 60 * 60 * 1000; // at most one opener every 2 hours per user
const MAX_JOB_ATTEMPTS = 3;
const RETRY_DELAY_MS = 60 * 1000;

const LANGUAGE_RULES = {
    mirror: 'Reply in the same language and script the user writes in: natural Hindi in Devanagari script (e.g. "नमस्ते! कैसी हो?", "आज का दिन कैसा रहा? 😊") if they write in Hindi or ask for Hindi, Hinglish (Hindi in Roman letters) if they write Hinglish, English if they write English.',
    hinglish: 'Write in casual, conversational Hinglish (Hindi written in Roman letters, mixed with English). BUT if the user writes in Hindi or asks to speak in Hindi, switch to natural Hindi in Devanagari script.',
    hindi: 'Write in natural, conversational Hindi using Devanagari script (e.g. "नमस्ते! कैसी हो?", "आज का दिन कैसा रहा? 😊"). Keep it plain, relaxed and friendly.',
    english: 'Write in simple, casual Indian English. BUT if the user writes in Hindi or asks for Hindi, switch to natural Hindi in Devanagari script.',
};

const OPENER_LANGUAGES = ['hinglish', 'hinglish', 'hindi', 'english'];

let ioInstance = null;
const openersInFlight = new Set();
const replyTimers = new Map();

const startOfToday = () => {
    const d = new Date();
    d.setHours(0, 0, 0, 0);
    return d;
};

const randomBetween = (min, max) => min + Math.random() * Math.max(0, max - min);

const getAiSettings = async () => {
    const settings = await AppSettings.getSettings();
    return settings.aiCompanions || {};
};

/**
 * Call Gemini, clean the output and run it through content moderation.
 * Retries once if the output is empty or fails moderation.
 */
const generateSafeMessage = async ({ systemInstruction, prompt, companion, persona, style = styleForLevel(), userMessage = '' }) => {
    if (!isAnyAiConfigured()) return null;
    for (let attempt = 0; attempt < 2; attempt++) {
        try {
            const genResult = await generateText({ systemInstruction, prompt, maxOutputTokens: style.maxTokens, temperature: 0.7 });
            if (!genResult || !genResult.text) break;
            const { text, inputTokens, outputTokens } = genResult;

            AiPersona.updateOne(
                { _id: persona._id },
                { $inc: { 'stats.inputTokens': inputTokens, 'stats.outputTokens': outputTokens } }
            ).catch(() => { });

            const cleaned = cleanGeneratedReply(text, companion.profile?.name, style, userMessage, genResult.finishReason);
            if (cleaned && validateMessageContent(cleaned).isValid) {
                return cleaned;
            }
            logger.warn(`[AI] Discarded generated message for companion ${companion._id} (attempt ${attempt + 1})`);
        } catch (err) {
            logger.warn(`[AI] Gemini call failed for companion ${companion._id}: ${err.message}`);
            break;
        }
    }
    return null;
};

class AiCompanionService {
    setIO(io) {
        ioInstance = io;
        aiAvailability.setIO(io);
    }

    async isEnabled() {
        const aiSettings = await getAiSettings();
        return aiSettings.enabled !== false;
    }

    /**
     * Store a message from the companion, update the chat and notify the user.
     */
    async _deliverMessage({ chat, companion, user, content, kind }) {
        // Availability is published before the message event, including openers.
        await aiAvailability.markAvailable(companion._id);
        const message = await Message.create({
            chatId: chat._id,
            senderId: companion._id,
            receiverId: user._id,
            content,
            messageType: 'text',
            status: 'sent',
            aiGenerated: kind,
        });

        await Chat.updateOne(
            { _id: chat._id },
            {
                $set: { lastMessage: message._id, lastMessageAt: message.createdAt, isActive: true },
                $pull: { deletedBy: { userId: user._id } },
                $inc: { totalMessageCount: 1, [`messageCountByUser.${companion._id}`]: 1 },
            }
        );
        await Chat.updateOne(
            { _id: chat._id, 'participants.userId': user._id },
            { $inc: { 'participants.$.unreadCount': 1 } }
        );

        const populatedMessage = message.toObject();
        populatedMessage.senderId = { _id: companion._id, profile: companion.profile, isAiCompanion: true };
        populatedMessage.receiverId = { _id: user._id, profile: user.profile };

        if (ioInstance) {
            emitNewMessage(ioInstance, chat._id.toString(), populatedMessage);
        }

        // Push notification title carries the AI label too
        const labelledSender = {
            ...companion,
            profile: { ...companion.profile, name: process.env.SHOW_AI_LABELS === 'true' ? `${companion.profile?.name || 'AI Companion'} (AI)` : companion.profile?.name },
        };
        chatNotificationService.notifyNewMessage(user._id, labelledSender, {
            chatId: chat._id,
            messageId: message._id,
            messageType: 'text',
            content,
            attachments: [],
            gifts: [],
        }).catch((err) => logger.error(`[AI] Push notification failed: ${err.message}`));

        return message;
    }

    // ─────────────────────────── Openers ───────────────────────────

    /**
     * Possibly start a new chat between an AI companion and this male user.
     * Safe to call often: respects the daily cap, a minimum gap, and the user's opt-out.
     */
    async maybeSendOpener(maleUserId) {
        const key = maleUserId.toString();
        if (openersInFlight.has(key)) return { sent: false, reason: 'in_flight' };
        openersInFlight.add(key);

        try {
            if (!(await this.isEnabled())) return { sent: false, reason: 'disabled' };

            const user = await User.findById(maleUserId)
                .select('role profile isBlocked isDeleted isActive showAiCompanions blockedUsers blockedBy')
                .lean();
            if (!user || user.role !== 'male' || user.isBlocked || user.isDeleted || !user.isActive) {
                return { sent: false, reason: 'ineligible_user' };
            }
            if (user.showAiCompanions === false) return { sent: false, reason: 'opted_out' };

            const aiSettings = await getAiSettings();
            const dailyCap = aiSettings.openersPerUserPerDay ?? 2;
            if (dailyCap <= 0) return { sent: false, reason: 'cap_zero' };

            const recentOpeners = await Message.find({
                receiverId: user._id,
                aiGenerated: 'opener',
                createdAt: { $gte: startOfToday() },
            }).select('createdAt').sort({ createdAt: -1 }).lean();

            if (recentOpeners.length >= dailyCap) return { sent: false, reason: 'daily_cap' };
            if (recentOpeners[0] && Date.now() - recentOpeners[0].createdAt.getTime() < OPENER_MIN_GAP_MS) {
                return { sent: false, reason: 'too_soon' };
            }

            // Companions this user already has any chat with are skipped
            const existingChats = await Chat.find({ 'participants.userId': user._id })
                .select('participants.userId')
                .lean();
            const excluded = new Set([
                ...existingChats.flatMap((c) => c.participants.map((p) => p.userId.toString())),
                ...(user.blockedUsers || []).map((id) => id.toString()),
                ...(user.blockedBy || []).map((id) => id.toString()),
            ]);

            const personas = await AiPersona.find({ isActive: true }).lean();
            const candidateIds = personas
                .map((p) => p.userId.toString())
                .filter((id) => !excluded.has(id));
            if (candidateIds.length === 0) return { sent: false, reason: 'no_candidates' };

            const companions = await User.find({
                _id: { $in: candidateIds },
                isAiCompanion: true,
                isActive: true,
                isBlocked: { $ne: true },
                isDeleted: false,
            }).select('profile isAiCompanion').lean();
            if (companions.length === 0) return { sent: false, reason: 'no_candidates' };

            const companion = companions[Math.floor(Math.random() * companions.length)];
            const persona = personas.find((p) => p.userId.toString() === companion._id.toString());

            const languageStyle = persona.languageStyle === 'mirror'
                ? OPENER_LANGUAGES[Math.floor(Math.random() * OPENER_LANGUAGES.length)]
                : persona.languageStyle;

            const style = styleForLevel(1);
            const systemInstruction = buildSystemInstruction(companion, persona, user, LANGUAGE_RULES[languageStyle], style);
            const prompt = 'Start with one ordinary greeting or a short question about their day. No flattery or assumed familiarity.';
            let content = await generateSafeMessage({ systemInstruction, prompt, companion, persona, style });
            if (!content) {
                content = smartReplyEngine.generateReply({
                    userMessage: 'hi', companion, persona: { ...persona, languageStyle }, style,
                });
            }
            if (!content) return { sent: false, reason: 'generation_failed' };

            const chat = await Chat.create({
                participants: [
                    { userId: companion._id, role: 'female' },
                    { userId: user._id, role: 'male' },
                ],
                isActive: true,
            });

            await this._deliverMessage({ chat, companion, user, content, kind: 'opener' });
            await AiPersona.updateOne({ _id: persona._id }, { $inc: { 'stats.openersSent': 1 } });

            logger.info(`🤖 AI opener sent from ${companion._id} to ${user._id}`);
            return { sent: true, chatId: chat._id };
        } catch (error) {
            logger.error(`[AI] Opener failed for ${maleUserId}: ${error.message}`);
            return { sent: false, reason: 'error' };
        } finally {
            openersInFlight.delete(key);
        }
    }

    // ─────────────────────────── Replies ───────────────────────────

    /**
     * Schedule a delayed reply after a user messages an AI companion.
     * If a reply is already pending for this chat, it will answer the new message too.
     */
    async scheduleReply({ chatId, companionId, userId }) {
        try {
            if (!(await this.isEnabled())) return;

            const [aiSettings, persona] = await Promise.all([
                getAiSettings(),
                AiPersona.findOne({ userId: companionId, isActive: true }).select('replyDelayMinSeconds replyDelayMaxSeconds').lean(),
            ]);
            if (!persona) return;

            const envMin = process.env.AI_REPLY_DELAY_MIN_SECONDS !== undefined ? Number(process.env.AI_REPLY_DELAY_MIN_SECONDS) : null;
            const envMax = process.env.AI_REPLY_DELAY_MAX_SECONDS !== undefined ? Number(process.env.AI_REPLY_DELAY_MAX_SECONDS) : null;

            const availability = await aiAvailability.noteUserMessage(companionId);
            if (!availability) return;
            const finiteDelay = (value, fallback) => Number.isFinite(Number(value)) && Number(value) >= 0 ? Number(value) : fallback;
            let minSec = finiteDelay(envMin ?? persona.replyDelayMinSeconds ?? aiSettings.replyDelayMinSeconds, 1);
            let maxSec = finiteDelay(envMax ?? persona.replyDelayMaxSeconds ?? aiSettings.replyDelayMaxSeconds, 3);
            // Preserve the existing short cadence once available. The separate
            // away-to-available delay is always honoured and never fast-forwarded.
            if (envMin === null && persona.replyDelayMinSeconds == null && minSec > 5) minSec = 1;
            if (envMax === null && persona.replyDelayMaxSeconds == null && maxSec > 6) maxSec = 3;
            maxSec = Math.max(minSec, maxSec);
            const runAt = availability.available
                ? new Date(Date.now() + randomBetween(minSec, maxSec) * 1000)
                : new Date(availability.runAt);

            const queued = await AiReplyJob.findOneAndUpdate(
                { chatId, status: 'pending' },
                {
                    $setOnInsert: { chatId, status: 'pending' },
                    $min: { runAt },
                    $set: { companionId, userId },
                },
                { upsert: true, new: true }
            );
            // Do not push a pending reply back each time the user sends a line.
            const key = String(chatId);
            const dueAt = new Date(queued.runAt).getTime();
            const existingTimer = replyTimers.get(key);
            if (!existingTimer || dueAt < existingTimer.dueAt) {
                if (existingTimer) clearTimeout(existingTimer.timer);
                const timer = setTimeout(() => {
                    replyTimers.delete(key);
                    this.processDueReplies().catch(err => logger.error(`[AI] Reply processing: ${err.message}`));
                }, Math.max(0, dueAt - Date.now()));
                timer.unref?.();
                replyTimers.set(key, { timer, dueAt });
            }
        } catch (error) {
            // Duplicate key = another request created the pending job first; that's fine
            if (error.code !== 11000) {
                logger.error(`[AI] Failed to schedule reply for chat ${chatId}: ${error.message}`);
            }
        }
    }

    /**
     * Claim and process due reply jobs. Called by the AI reply scheduler.
     */
    async processDueReplies(batchSize = 5) {
        // Recover jobs stuck in processing (e.g. server restarted mid-job)
        await AiReplyJob.updateMany(
            { status: 'processing', lockedAt: { $lt: new Date(Date.now() - 5 * 60 * 1000) } },
            { $set: { status: 'pending', runAt: new Date() } }
        ).catch(() => { });

        if (!(await this.isEnabled())) return 0;

        let processed = 0;
        for (let i = 0; i < batchSize; i++) {
            const job = await AiReplyJob.findOneAndUpdate(
                { status: 'pending', runAt: { $lte: new Date() } },
                { $set: { status: 'processing', lockedAt: new Date() }, $inc: { attempts: 1 } },
                { sort: { runAt: 1 }, new: true }
            );
            if (!job) break;

            try {
                const result = await this._processReplyJob(job);
                job.status = result === 'sent' ? 'done' : 'skipped';
                job.lastError = result === 'sent' ? undefined : result;
                await job.save();
            } catch (error) {
                logger.error(`[AI] Reply job ${job._id} failed: ${error.message}`);
                job.lastError = error.message;
                if (job.attempts >= MAX_JOB_ATTEMPTS) {
                    job.status = 'failed';
                } else {
                    job.status = 'pending';
                    job.runAt = new Date(Date.now() + RETRY_DELAY_MS * job.attempts);
                }
                await job.save().catch((e) => {
                    // A newer pending job for this chat already exists; drop this one
                    if (e.code === 11000) {
                        return AiReplyJob.updateOne({ _id: job._id }, { $set: { status: 'skipped' } });
                    }
                    throw e;
                });
            }
            processed++;
        }
        return processed;
    }

    async _processReplyJob(job) {
        const chat = await Chat.findOne({ _id: job.chatId, isActive: true }).lean();
        if (!chat) return 'chat_missing';

        const [companion, user, persona] = await Promise.all([
            User.findOne({ _id: job.companionId, isAiCompanion: true, isActive: true, isBlocked: { $ne: true }, isDeleted: false })
                .select('profile isAiCompanion blockedUsers').lean(),
            User.findOne({ _id: job.userId, isDeleted: false })
                .select('profile role isBlocked blockedUsers').lean(),
            AiPersona.findOne({ userId: job.companionId, isActive: true }).lean(),
        ]);
        if (!companion || !persona) return 'companion_inactive';
        if (!user || user.isBlocked) return 'user_inactive';

        const blocked = (user.blockedUsers || []).some((id) => id.toString() === companion._id.toString())
            || (companion.blockedUsers || []).some((id) => id.toString() === user._id.toString());
        if (blocked) return 'blocked';

        const history = await Message.find({ chatId: chat._id, isDeleted: { $ne: true } })
            .sort({ createdAt: -1 })
            .limit(HISTORY_LIMIT)
            .select('senderId content messageType gifts createdAt')
            .lean();
        history.reverse();

        const last = history[history.length - 1];
        if (!last || last.senderId.toString() === companion._id.toString()) {
            return 'already_replied';
        }

        const aiSettings = await getAiSettings();
        const repliesToday = await Message.countDocuments({
            receiverId: user._id,
            aiGenerated: 'reply',
            createdAt: { $gte: startOfToday() },
        });
        if (repliesToday >= (aiSettings.repliesPerUserPerDay ?? 150)) return 'daily_cap';

        const companionName = companion.profile?.name || 'You';
        const userName = user.profile?.name || 'User';
        const transcript = history.map((m) => {
            const who = m.senderId.toString() === companion._id.toString() ? companionName : userName;
            let text = m.content;
            if (m.messageType === 'image') text = `[sent a photo]${m.content ? ` ${m.content}` : ''}`;
            if (m.messageType === 'gift') text = `[sent a gift: ${(m.gifts || []).map((g) => g.giftName).join(', ')}]${m.content ? ` ${m.content}` : ''}`;
            if (m.messageType === 'video_call') text = '[tried to start a call]';
            return `${who}: ${text || ''}`;
        }).join('\n');

        // Detect if user wrote in Hindi or asked to speak in Hindi
        const userText = (last.content || '').trim();
        const hasDevanagari = /[\u0900-\u097F]/.test(userText);
        const wantsHindi = /(hindi me|hindi mein|hindi bolo|hindi aati|hindi aati hai|hindi bolti|speak in hindi|talk in hindi|hindi me baat|हिंदी)/i.test(userText);

        let effectiveStyle = persona.languageStyle || 'mirror';
        if (hasDevanagari || wantsHindi) {
            effectiveStyle = 'hindi';
        }

        const style = getConversationStyle(chat, user._id);
        const systemInstruction = buildSystemInstruction(
            companion,
            persona,
            user,
            LANGUAGE_RULES[effectiveStyle] || LANGUAGE_RULES.mirror,
            style
        );
        const prompt = `Chat so far:\n${transcript}\n\nWrite ${companionName}'s next message replying to ${userName}.${effectiveStyle === 'hindi' ? ' Reply in natural Hindi script (Devanagari).' : ''} Only the message text.`;

        let content = await generateSafeMessage({ systemInstruction, prompt, companion, persona, style, userMessage: userText });
        const recentReplies = new Set(history.filter(message => message.senderId.toString() === companion._id.toString()).slice(-3).map(message => message.content));
        if (content && recentReplies.has(content)) content = null;
        if (!content) {
            logger.info(`[AI] LLM unavailable or output empty, generating contextual human-like reply for ${companionName}`);
            content = smartReplyEngine.generateReply({
                userMessage: last.content,
                companion,
                persona: { ...persona, languageStyle: effectiveStyle },
                user,
                history,
                style
            });
        }
        content = formatChatReply(content, style);
        if (!content || !validateMessageContent(content).isValid) throw new Error('Generation failed or was filtered');

        await aiAvailability.markAvailable(companion._id);
        // Emit typing indicator 1 second before delivering message for realism
        if (ioInstance) {
            try {
                ioInstance.to(`chat:${chat._id}`).emit('chat:typing', {
                    chatId: chat._id.toString(),
                    userId: companion._id.toString(),
                    isTyping: true,
                });
                await new Promise((resolve) => setTimeout(resolve, 1000));
                ioInstance.to(`chat:${chat._id}`).emit('chat:typing', {
                    chatId: chat._id.toString(),
                    userId: companion._id.toString(),
                    isTyping: false,
                });
            } catch (e) {
                // Ignore socket typing errors
            }
        }

        await this._deliverMessage({ chat, companion, user, content, kind: 'reply' });
        await AiPersona.updateOne({ _id: persona._id }, { $inc: { 'stats.repliesSent': 1 } });
        return 'sent';
    }

    // ─────────────────────────── Admin ───────────────────────────

    async listCompanions() {
        const companions = await User.find({ isAiCompanion: true, isDeleted: false })
            .select('profile isActive isBlocked createdAt')
            .sort({ createdAt: -1 })
            .lean();
        const personas = await AiPersona.find({ userId: { $in: companions.map((c) => c._id) } }).lean();
        const byUser = new Map(personas.map((p) => [p.userId.toString(), p]));
        return companions.map((c) => ({ ...c, persona: byUser.get(c._id.toString()) || null }));
    }

    async getCompanion(id) {
        const companion = await User.findOne({ _id: id, isAiCompanion: true, isDeleted: false })
            .select('profile isActive isBlocked createdAt')
            .lean();
        if (!companion) return null;
        const persona = await AiPersona.findOne({ userId: companion._id }).lean();
        return { ...companion, persona };
    }

    /**
     * Create an AI companion account + persona.
     * AI accounts get a placeholder phone number starting with "00" so they can never receive an OTP.
     */
    async createCompanion(data) {
        const phoneNumber = `00${Date.now().toString().slice(-7)}${Math.floor(100 + Math.random() * 900)}`;
        const companion = await User.create({
            phoneNumber,
            role: 'female',
            approvalStatus: 'approved',
            isVerified: false,
            isAiCompanion: true,
            isActive: data.isActive !== false,
            profile: this._buildProfile(data),
        });

        try {
            const persona = await AiPersona.create({
                userId: companion._id,
                ...this._pickPersonaFields(data),
                isActive: data.isActive !== false,
            });
            return { ...companion.toObject(), persona: persona.toObject() };
        } catch (error) {
            // Don't leave a companion account without a persona
            await User.deleteOne({ _id: companion._id });
            throw error;
        }
    }

    async updateCompanion(id, data) {
        const companion = await User.findOne({ _id: id, isAiCompanion: true, isDeleted: false });
        if (!companion) return null;

        const profile = this._buildProfile(data, companion.profile?.toObject?.() || companion.profile || {});
        companion.profile = profile;
        if (data.isActive !== undefined) companion.isActive = !!data.isActive;
        companion.markModified('profile');
        await companion.save();

        const personaFields = this._pickPersonaFields(data);
        if (data.isActive !== undefined) personaFields.isActive = !!data.isActive;
        await AiPersona.findOneAndUpdate(
            { userId: companion._id },
            { $set: personaFields },
            { upsert: true, new: true, runValidators: true }
        );

        // Pending replies for a deactivated companion are dropped
        if (data.isActive === false) {
            await AiReplyJob.updateMany({ companionId: companion._id, status: 'pending' }, { $set: { status: 'skipped' } });
        }

        return this.getCompanion(companion._id);
    }

    async deleteCompanion(id) {
        const companion = await User.findOneAndUpdate(
            { _id: id, isAiCompanion: true, isDeleted: false },
            { $set: { isDeleted: true, isActive: false } },
            { new: true }
        );
        if (!companion) return false;
        await AiPersona.updateOne({ userId: companion._id }, { $set: { isActive: false } });
        await AiReplyJob.updateMany({ companionId: companion._id, status: 'pending' }, { $set: { status: 'skipped' } });
        return true;
    }

    _buildProfile(data, existing = {}) {
        const profile = { ...existing };
        if (data.name !== undefined) {
            profile.name = data.name;
            profile.name_en = data.name;
            profile.name_hi = data.name_hi || data.name;
        }
        if (data.age !== undefined) profile.age = data.age;
        if (data.bio !== undefined) {
            profile.bio = data.bio;
            profile.bio_en = data.bio;
            profile.bio_hi = data.bio_hi || data.bio;
        }
        if (data.occupation !== undefined) profile.occupation = data.occupation;
        if (Array.isArray(data.interests)) profile.interests = data.interests;
        if (Array.isArray(data.photos)) {
            profile.photos = data.photos.filter(Boolean).map((url, i) => ({ url, isPrimary: i === 0 }));
        }
        return profile;
    }

    _pickPersonaFields(data) {
        const fields = {};
        for (const key of ['personality', 'backstory', 'languageStyle', 'replyDelayMinSeconds', 'replyDelayMaxSeconds']) {
            if (data[key] !== undefined) fields[key] = data[key] === '' ? null : data[key];
        }
        if (fields.personality === null) delete fields.personality;
        if (fields.backstory === null) fields.backstory = '';
        return fields;
    }
}

export default new AiCompanionService();
