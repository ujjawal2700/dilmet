import User from '../../models/User.js';
import AppSettings from '../../models/AppSettings.js';
import memoryCache from '../../core/cache/memoryCache.js';
import { invalidateUserCache } from '../../middleware/auth.js';
import { IDLE_TIMEOUT_MS, randomDuration, awayReplyDelay, availabilityAction } from './aiAvailabilityPolicy.js';

let io;
const eligible = { isAiCompanion: true, isActive: true, isDeleted: false, isBlocked: { $ne: true } };
const fields = 'isOnline aiPresenceActiveUntil aiPresenceNextAt aiPresenceWakeAt aiLastUserMessageAt';
const publish = (user, available, now) => {
    invalidateUserCache(user._id);
    for (const key of memoryCache.keys()) if (String(key).includes('discover')) memoryCache.delete(key);
    io?.emit(available ? 'user:online' : 'user:offline', {
        userId: String(user._id), isAiCompanion: true,
        availability: available ? 'available' : 'away', lastSeen: now,
    });
};

class AiAvailabilityService {
    setIO(instance) { io = instance; }

    async noteUserMessage(companionId, now = new Date()) {
        const activeUntil = new Date(now.getTime() + IDLE_TIMEOUT_MS);
        // Renew and read availability atomically, so an idle transition cannot
        // race a new message and leave an active session marked away.
        const user = await User.findOneAndUpdate({ _id: companionId, ...eligible }, {
            $max: { aiPresenceActiveUntil: activeUntil, aiPresenceNextAt: activeUntil },
            $set: { aiLastUserMessageAt: now },
        }, { new: true }).select(fields).lean();
        if (!user) return null;
        if (user.isOnline) return { available: true };
        const proposed = new Date(now.getTime() + awayReplyDelay());
        // Keep the earliest wake-up. Repeated messages cannot postpone it.
        await User.updateOne({ _id: companionId, ...eligible, $or: [
            { aiPresenceWakeAt: { $exists: false } }, { aiPresenceWakeAt: null }, { aiPresenceWakeAt: { $gt: proposed } },
        ] }, { $set: { aiPresenceWakeAt: proposed } });
        const state = await User.findById(companionId).select('aiPresenceWakeAt').lean();
        return { available: false, runAt: state?.aiPresenceWakeAt || proposed };
    }

    async markAvailable(companionId, now = new Date()) {
        const previous = await User.findOneAndUpdate({ _id: companionId, ...eligible }, {
            $set: { isOnline: true, lastSeen: now },
            $max: { aiPresenceActiveUntil: new Date(now.getTime() + 15000), aiPresenceNextAt: new Date(now.getTime() + randomDuration(60, 240)) },
            $unset: { aiPresenceWakeAt: 1 },
        }, { new: false }).lean();
        if (previous && !previous.isOnline) publish(previous, true, now);
    }

    async markAway(companionId, now = new Date(), force = false) {
        const previous = await User.findOneAndUpdate({ _id: companionId, isAiCompanion: true,
            ...(force ? {} : { $or: [{ aiPresenceActiveUntil: { $lte: now } }, { aiPresenceActiveUntil: { $exists: false } }] }),
        }, {
            $set: { isOnline: false, lastSeen: now, aiPresenceNextAt: new Date(now.getTime() + randomDuration(60, 300)) },
            $unset: { aiLastUserMessageAt: 1, aiPresenceActiveUntil: 1 },
        }, { new: false }).lean();
        if (previous?.isOnline) publish(previous, false, now);
    }

    async tick(now = new Date()) {
        const settings = await AppSettings.getSettings();
        if (settings.aiCompanions?.enabled === false) {
            const online = await User.find({ isAiCompanion: true, isOnline: true }).select('_id').lean();
            for (const user of online) await this.markAway(user._id, now, true);
            return;
        }
        const users = await User.find({ ...eligible, $or: [
            { aiPresenceNextAt: { $exists: false } }, { aiPresenceNextAt: { $lte: now } },
            { aiPresenceWakeAt: { $lte: now } },
            { isOnline: true, aiLastUserMessageAt: { $exists: true }, aiPresenceActiveUntil: { $lte: now } },
        ] }).select(fields).sort({ aiPresenceNextAt: 1 }).limit(100).lean();
        for (const user of users) {
            const action = availabilityAction(user, now);
            if (action === 'available' || (action === 'initialize' && Math.random() < 0.3)) await this.markAvailable(user._id, now);
            else if (action === 'away') await this.markAway(user._id, now);
            else if (action === 'initialize') await User.updateOne({ _id: user._id, ...eligible, aiPresenceNextAt: { $exists: false } }, {
                $set: { aiPresenceNextAt: new Date(now.getTime() + randomDuration(60, 300)) },
            });
        }
    }
}
export default new AiAvailabilityService();
