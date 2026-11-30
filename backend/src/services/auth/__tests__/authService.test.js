import { jest, describe, test, expect, beforeEach } from '@jest/globals';
import jwt from 'jsonwebtoken';

process.env.JWT_SECRET = 'local-auth-regression-tests-only';
const User = { findOne: jest.fn(), create: jest.fn(), deleteOne: jest.fn() };
const Otp = { deleteOne: jest.fn().mockResolvedValue({}), findOneAndUpdate: jest.fn(), findOneAndDelete: jest.fn() };
const PendingSignup = { findOneAndUpdate: jest.fn(), findOneAndDelete: jest.fn() };
const Transaction = { create: jest.fn() };
const session = { startTransaction: jest.fn(), commitTransaction: jest.fn(), abortTransaction: jest.fn(), endSession: jest.fn() };
const sms = { sendOTP: jest.fn() };
for (const [name, model] of Object.entries({ User, Otp, PendingSignup, Transaction })) {
    jest.unstable_mockModule(`../../../models/${name}.js`, () => ({ default: model }));
}
jest.unstable_mockModule('../../../models/AppSettings.js', () => ({ default: { getSettings: async () => ({ adminSecret: '654321' }) } }));
jest.unstable_mockModule('../../../models/Referral.js', () => ({ default: {} }));
jest.unstable_mockModule('../../../models/DeletedAccount.js', () => ({ default: { deleteOne: jest.fn() } }));
jest.unstable_mockModule('mongoose', () => ({ default: { startSession: async () => session } }));
jest.unstable_mockModule('../../sms/smsHubService.js', () => sms);
jest.unstable_mockModule('../../translate/translateService.js', () => ({ translateProfileData: async (data) => data }));
const auth = await import('../authService.js');
const { validateSignupDetails } = await import('../signupValidation.js');
const details = { name: 'Test Customer', role: 'male', dateOfBirth: '2000-01-01', acceptedLegal: true, termsVersion: '2026-09-29', privacyVersion: '2026-09-29' };
const phone = '919876543210';
const onboardingToken = () => jwt.sign({ phoneNumber: phone, purpose: 'onboarding' }, process.env.JWT_SECRET, { expiresIn: '30m' });

beforeEach(() => {
    process.env.MOCK_OTP_ENABLED = 'false';
    jest.clearAllMocks();
    User.findOne.mockResolvedValue(null);
    Otp.findOneAndDelete.mockResolvedValue({ _id: 'otp' });
    PendingSignup.findOneAndUpdate.mockResolvedValue(null);
    PendingSignup.findOneAndDelete.mockResolvedValue({ phoneNumber: phone });
    User.create.mockImplementation(async ([payload]) => [{ _id: 'customer', ...payload }]);
});

describe('phone-first authentication', () => {
    test('sends OTP for an unknown phone and normalizes it', async () => {
        const response = await auth.requestLoginOtp('9876543210');
        expect(response.mockOtpEnabled).toBe(false);
        expect(response).not.toHaveProperty('mockOtpCode');
        expect(sms.sendOTP).toHaveBeenCalledWith(phone, expect.stringMatching(/^\d{6}$/));
        expect(User.create).not.toHaveBeenCalled();
    });
    test('signup entry point also sends OTP for an existing account', async () => {
        User.findOne.mockResolvedValue({ _id: 'existing' });
        await auth.requestSignupOtp({ phoneNumber: phone });
        expect(sms.sendOTP).toHaveBeenCalled();
    });
    test('existing verified phone logs in without onboarding or reward', async () => {
        const user = { _id: 'existing', role: 'male', isActive: true };
        User.findOne.mockResolvedValue(user);
        expect(await auth.verifyLoginOtp(phone, '765432')).toEqual({ user });
        expect(PendingSignup.findOneAndUpdate).not.toHaveBeenCalled();
        expect(Transaction.create).not.toHaveBeenCalled();
    });
    test('new phone gets only an onboarding token, without creating an account', async () => {
        const result = await auth.verifyLoginOtp(phone, '765432');
        expect(result).toMatchObject({ onboardingRequired: true, returningSignup: false });
        expect(jwt.verify(result.onboardingToken, process.env.JWT_SECRET)).toMatchObject({ phoneNumber: phone, purpose: 'onboarding' });
        expect(User.create).not.toHaveBeenCalled();
        expect(Transaction.create).not.toHaveBeenCalled();
    });
    test('unfinished signup returns welcome-back status after re-verifying OTP', async () => {
        PendingSignup.findOneAndUpdate.mockResolvedValue({ phoneNumber: phone });
        expect(await auth.verifyLoginOtp(phone, '765432')).toMatchObject({ onboardingRequired: true, returningSignup: true });
    });
    test('invalid, expired, or already consumed OTP cannot start signup', async () => {
        Otp.findOneAndDelete.mockResolvedValue(null);
        await expect(auth.verifyLoginOtp(phone, '765432')).rejects.toThrow('Invalid or expired OTP');
        expect(Otp.findOneAndDelete.mock.calls[0][0]).toMatchObject({ otp: '765432', expiresAt: { $gt: expect.any(Date) } });
        expect(PendingSignup.findOneAndUpdate).not.toHaveBeenCalled();
    });
});

describe('signup completion', () => {
    test.each(['name', 'role', 'dateOfBirth', 'acceptedLegal'])('rejects missing %s without creating account or bonus', async (field) => {
        const data = { ...details };
        delete data[field];
        await expect(auth.completeSignup(onboardingToken(), data)).rejects.toThrow();
        expect(User.create).not.toHaveBeenCalled();
        expect(Transaction.create).not.toHaveBeenCalled();
    });
    test('male signup needs no photo or document and credits the existing 20-coin reward immediately', async () => {
        const user = await auth.completeSignup(onboardingToken(), { ...details, phoneNumber: '911111111111', age: 99 });
        expect(user).toMatchObject({ phoneNumber: phone, role: 'male', coinBalance: 20, approvalStatus: 'approved', profile: { name: details.name, dateOfBirth: details.dateOfBirth } });
        expect(user.profile.age).not.toBe(99);
        expect(user.legalConsent.acceptedAt).toBeInstanceOf(Date);
        expect(user.lastDailyRewardDate).toBeInstanceOf(Date);
        expect(Transaction.create).toHaveBeenCalledTimes(1);
        expect(session.commitTransaction).toHaveBeenCalledTimes(1);
    });
    test('female signup requires the existing Aadhaar verification', async () => {
        await expect(auth.completeSignup(onboardingToken(), { ...details, role: 'female' })).rejects.toThrow('Aadhaar');
        expect(User.create).not.toHaveBeenCalled();
        const user = await auth.completeSignup(onboardingToken(), { ...details, role: 'female', aadhaarCardUrl: 'data:image/png;base64,document' });
        expect(user).toMatchObject({ role: 'female', approvalStatus: 'approved', isVerified: true });
        expect(Transaction.create).not.toHaveBeenCalled();
    });
    test('replayed completion cannot award another bonus', async () => {
        User.findOne.mockResolvedValue({ _id: 'existing', isDeleted: false });
        await expect(auth.completeSignup(onboardingToken(), details)).rejects.toThrow('already exists');
        expect(Transaction.create).not.toHaveBeenCalled();
    });
    test('consumed pending signup aborts completion before account creation', async () => {
        PendingSignup.findOneAndDelete.mockResolvedValue(null);
        await expect(auth.completeSignup(onboardingToken(), details)).rejects.toThrow('verify your phone');
        expect(User.create).not.toHaveBeenCalled();
        expect(session.abortTransaction).toHaveBeenCalled();
    });
    test('normal login token and expired onboarding token cannot complete signup', async () => {
        await expect(auth.completeSignup(auth.generateToken('existing', 'male'), details)).rejects.toThrow('verify your phone');
        const expired = jwt.sign({ phoneNumber: phone, purpose: 'onboarding' }, process.env.JWT_SECRET, { expiresIn: -1 });
        await expect(auth.completeSignup(expired, details)).rejects.toThrow('verify your phone');
    });
    test.each(['2026-02-30', 'invalid', '2020-01-01', '1900-01-01'])('rejects invalid or ineligible DOB %s', (dateOfBirth) => {
        expect(() => validateSignupDetails({ ...details, dateOfBirth }, new Date('2026-11-30'))).toThrow();
    });
    test('age boundary uses the full date of birth', () => {
        expect(validateSignupDetails({ ...details, dateOfBirth: '2008-11-30' }, new Date('2026-11-30')).age).toBe(18);
        expect(() => validateSignupDetails({ ...details, dateOfBirth: '2008-12-01' }, new Date('2026-11-30'))).toThrow();
    });
});

describe('environment controlled mock OTP', () => {
    test('production mock mode stores the configured code', async () => {
        process.env.NODE_ENV = 'production';
        process.env.MOCK_OTP_ENABLED = 'true';
        process.env.MOCK_OTP_CODE = '654321';
        const response = await auth.requestLoginOtp(phone);
        expect(response).toMatchObject({ mockOtpEnabled: true, mockOtpCode: '654321' });
        expect(Otp.findOneAndUpdate).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ otp: '654321', isMock: true }), expect.anything());
        const result = await auth.verifyLoginOtp(phone, '654321');
        expect(result.onboardingRequired).toBe(true);
        expect(Otp.findOneAndDelete).toHaveBeenCalledWith(expect.objectContaining({ otp: '654321', isMock: true }));
        await expect(auth.verifyLoginOtp(phone, '123456')).rejects.toThrow('Invalid or expired OTP');
    });
    test('real mode never uses a hardcoded development/admin bypass', async () => {
        process.env.NODE_ENV = 'development';
        Otp.findOneAndDelete.mockResolvedValue(null);
        await expect(auth.verifyLoginOtp(phone, '123456')).rejects.toThrow('Invalid or expired OTP');
        expect(Otp.findOneAndDelete).toHaveBeenCalledWith(expect.objectContaining({ otp: '123456', isMock: { $ne: true } }));
    });
    test('SMS failure removes the pending request and returns an error', async () => {
        sms.sendOTP.mockRejectedValueOnce(new Error('delivery unavailable'));
        await expect(auth.requestLoginOtp(phone)).rejects.toThrow('delivery unavailable');
        expect(Otp.deleteOne).toHaveBeenCalledWith(expect.objectContaining({ phoneNumber: phone, type: 'login' }));
    });
});
