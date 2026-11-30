/**
 * Auth Service - Authentication Logic
 * @owner: Sujal
 * @purpose: Handle user registration and login
 */

import jwt from 'jsonwebtoken';
import { generateOtp } from '../../utils/otp.js';
import { CURRENT_PRIVACY_VERSION, CURRENT_TERMS_VERSION } from '../../config/legal.js';
import User from '../../models/User.js';
import { getEnvConfig } from '../../config/env.js';
import { BadRequestError, UnauthorizedError } from '../../utils/errors.js';
import { normalizeReferralCode, generateReferralId } from '../../utils/referral.js';
import AppSettings from '../../models/AppSettings.js';
import Referral from '../../models/Referral.js';
import mongoose from 'mongoose';
import PendingSignup from '../../models/PendingSignup.js';
import Transaction from '../../models/Transaction.js';
import { DAILY_REWARD_AMOUNT } from '../reward/dailyRewardService.js';
import { validateSignupDetails } from './signupValidation.js';

const { jwtSecret, jwtExpiresIn } = getEnvConfig();

const signToken = (id, role) => {
    return jwt.sign({ id, role }, jwtSecret, {
        expiresIn: jwtExpiresIn,
    });
};

import Otp from '../../models/Otp.js';
import { normalizePhoneNumber } from '../../utils/phoneNumber.js';
import * as smsService from '../sms/smsHubService.js';

// Both entry points use the same phone-first authentication flow.
export const requestLoginOtp = async (phoneNumber) => {
    const normalizedPhone = normalizePhoneNumber(phoneNumber);
    const otp = generateOtp();
    const { mockOtpEnabled } = getEnvConfig();
    await Otp.findOneAndUpdate(
        { phoneNumber: normalizedPhone, type: 'login' },
        { otp, isMock: mockOtpEnabled, expiresAt: new Date(Date.now() + 10 * 60 * 1000) },
        { upsert: true, new: true }
    );
    try {
        await smsService.sendOTP(normalizedPhone, otp);
    } catch (error) {
        await Otp.deleteOne({ phoneNumber: normalizedPhone, type: 'login', otp }).catch(() => {});
        throw error;
    }
    return {
        message: mockOtpEnabled ? 'Test OTP is ready. Enter the configured test code.' : 'OTP sent successfully',
        mockOtpEnabled,
        ...(mockOtpEnabled ? { mockOtpCode: otp } : {}),
    };
};

export const requestSignupOtp = ({ phoneNumber }) => requestLoginOtp(phoneNumber);

export const verifyLoginOtp = async (phoneNumber, otpCode) => {
    const normalizedPhone = normalizePhoneNumber(phoneNumber);
    const user = await User.findOne({ phoneNumber: normalizedPhone, isDeleted: false });
    const { mockOtpEnabled, mockOtpCode } = getEnvConfig();
    if (!/^\d{6}$/.test(String(otpCode || '')) || (mockOtpEnabled && String(otpCode) !== mockOtpCode)) {
        throw new BadRequestError('Invalid or expired OTP');
    }
    const query = {
        phoneNumber: normalizedPhone, type: 'login', otp: String(otpCode),
        isMock: mockOtpEnabled ? true : { $ne: true }, expiresAt: { $gt: new Date() },
    };
    // Consume atomically: an OTP can only be verified once, even in parallel requests.
    const otpRecord = await Otp.findOneAndDelete(query);
    if (!otpRecord) throw new BadRequestError('Invalid or expired OTP');
    if (user && !user.isAiCompanion) {
        if (user.isBlocked || !user.isActive) throw new UnauthorizedError('Your account is unavailable. Please contact Support.');
        return { user };
    }
    if (user?.isAiCompanion) throw new BadRequestError('This phone number is unavailable');
    const previous = await PendingSignup.findOneAndUpdate(
        { phoneNumber: normalizedPhone },
        { $set: { lastVerifiedAt: new Date() } },
        { upsert: true, new: false }
    );
    return {
        onboardingRequired: true,
        returningSignup: !!previous,
        phoneNumber: normalizedPhone,
        onboardingToken: jwt.sign({ phoneNumber: normalizedPhone, purpose: 'onboarding' }, jwtSecret, { expiresIn: '30m' })
    };
};

export const verifySignupOtp = verifyLoginOtp;

export const completeSignup = async (onboardingToken, userData, io = null, requestMetadata = {}) => {
    let decoded;
    try { decoded = jwt.verify(onboardingToken, jwtSecret); }
    catch { throw new UnauthorizedError('Please verify your phone number again.'); }
    if (decoded.purpose !== 'onboarding' || !decoded.phoneNumber) {
        throw new UnauthorizedError('Please verify your phone number again.');
    }
    const normalizedPhone = decoded.phoneNumber;
    const { role, aadhaarCardUrl, location, bio, interests, photos, referralCode, dateOfBirth } = userData;
    const { name, age } = validateSignupDetails(userData);
    const existingUser = await User.findOne({ phoneNumber: normalizedPhone });
    if (existingUser && !existingUser.isDeleted) throw new BadRequestError('Account already exists. Please login.');

    // Normalize referral code if provided
    const normalizedReferralCode = normalizeReferralCode(referralCode);
    let referrer = null;

    if (normalizedReferralCode) {
        const codeOwner = await User.findOne({ referralId: normalizedReferralCode, isDeleted: false });
        if (!codeOwner) {
            // User typed it wrong or it doesn't exist - but as per requirement, we should show error if wrong
            // Except for casing and spacing which are already handled by normalizeReferralCode
            throw new BadRequestError('Invalid referral ID. Please check and try again.');
        }
        // Referral program is male-only - a code belonging to a female user is a valid
        // code that simply isn't eligible for a reward, so signup proceeds without a referrer
        // rather than hard-blocking someone who already has a female friend's code.
        if (codeOwner.role === 'male') {
            referrer = codeOwner;
        }
    }

    // Remove from DeletedAccount collection if re-registering with same phone number
    const DeletedAccount = (await import('../../models/DeletedAccount.js')).default;

    // CRITICAL: Auto-translate name and bio for caching (cost optimization)
    // This translates once on signup and caches both languages in DB
    const { translateProfileData } = await import('../translate/translateService.js');
    const translatedProfile = await translateProfileData({ name, bio });

    // Build user object with cached translations
    const userPayload = {
        phoneNumber: normalizedPhone,
        role,
        signupCompletedAt: new Date(),
        legalConsent: {
            termsAccepted: true, privacyAccepted: true,
            termsVersion: CURRENT_TERMS_VERSION, privacyVersion: CURRENT_PRIVACY_VERSION,
            acceptedAt: new Date(), method: 'signup_checkbox',
            ipAddress: requestMetadata.ipAddress || '',
            userAgent: String(requestMetadata.userAgent || '').slice(0, 500),
        },
        genderPreference: role === 'male' ? 'female' : 'male', // Logic: Male -> Female, Female -> Male
        profile: {
            name: translatedProfile.name,
            name_en: translatedProfile.name_en,
            name_hi: translatedProfile.name_hi,
            age,
            dateOfBirth,
            location: {
                city: location || '', // Basic string for now until full geo implementation
                // Default coordinates will be [0,0] from schema
            },
            bio: translatedProfile.bio,
            bio_en: translatedProfile.bio_en,
            bio_hi: translatedProfile.bio_hi,
            interests,
            photos: photos?.map((p, i) => ({
                url: p.url || p, // Handle both object and string formats
                isPrimary: i === 0,
                uploadedAt: new Date()
            }))
        },
        referredBy: referrer ? referrer._id : null,
        referralId: generateReferralId()
    };

    // Female-specific setup
    if (role === 'female') {
        userPayload.verificationDocuments = {
            aadhaarCard: {
                url: aadhaarCardUrl || '',
                uploadedAt: new Date(),
                verified: true // Auto-verified since auto-approved
            }
        };
        // Auto-approve female users on signup
        userPayload.approvalStatus = 'approved';
        userPayload.isVerified = true;
    }

    if (role === 'male') {
        userPayload.approvalStatus = 'approved';
        userPayload.coinBalance = DAILY_REWARD_AMOUNT;
        userPayload.lastDailyRewardDate = new Date();
    }

    // Create user with session for transaction atomicity
    const session = await mongoose.startSession();
    session.startTransaction();

    let newUser;
    try {
        // Keep incomplete signups separate from active accounts. Consume the pending
        // record in the same transaction as account creation and the welcome reward.
        const pending = await PendingSignup.findOneAndDelete({ phoneNumber: normalizedPhone }, { session });
        if (!pending) throw new BadRequestError('Please verify your phone number again.');
        if (existingUser?.isDeleted) await User.deleteOne({ _id: existingUser._id }, { session });
        await DeletedAccount.deleteOne({ phoneNumber: normalizedPhone }, { session });
        newUser = await User.create([userPayload], { session });
        newUser = newUser[0];
        if (role === 'male') {
            await Transaction.create([{
                userId: newUser._id, type: 'bonus', direction: 'credit',
                amountCoins: DAILY_REWARD_AMOUNT, balanceBefore: 0,
                balanceAfter: DAILY_REWARD_AMOUNT, status: 'completed',
                description: 'Welcome bonus (first daily reward)'
            }], { session });
        }

        // Track the referral relationship. The coin reward is paid out later,
        // once this new user completes their first coin recharge (see
        // paymentController.js) - not immediately on signup.
        if (referrer) {
            const settings = await AppSettings.getSettings();
            if (settings.referral?.isEnabled) {
                await Referral.create([{
                    referrerId: referrer._id,
                    refereeId: newUser._id,
                    referralCode: normalizedReferralCode,
                    status: 'pending',
                }], { session });

                // Increment referral count (total people referred, regardless of reward status)
                await User.findByIdAndUpdate(referrer._id, { $inc: { referralCount: 1 } }, { session });

                // Send non-disturbing notification (handled after transaction commit)
                // Use setImmediate to avoid blocking the auth flow
                setImmediate(async () => {
                    try {
                        const Notification = (await import('../../models/Notification.js')).default;
                        const referralPath = '/male/referral';
                        const notification = await Notification.create({
                            userId: referrer._id,
                            type: 'system',
                            title: 'New Referral! 🎉',
                            message: `${newUser.profile.name} joined using your referral code. You'll earn coins once they make their first recharge.`,
                            actionUrl: referralPath
                        });

                        // Emit real-time notification if io is available
                        if (io) {
                            const { emitNotification } = await import('../../socket/index.js');
                            emitNotification(io, referrer._id, notification);
                        }
                    } catch (err) {
                        console.error('Failed to send referral notification:', err);
                    }
                });
            }
        }

        await session.commitTransaction();
    } catch (error) {
        await session.abortTransaction();
        if (error.code === 112 || error.code === 11000) {
            throw new BadRequestError('Signup is already being processed. Please log in or try again.');
        }
        throw error;
    } finally {
        await session.endSession();
    }

    return newUser;
};

export const generateToken = (userId, role) => {
    return signToken(userId, role);
};
