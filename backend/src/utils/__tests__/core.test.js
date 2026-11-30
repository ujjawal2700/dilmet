import { describe, test, expect } from '@jest/globals';
import { normalizePhoneNumber, isValidIndianPhoneNumber } from '../phoneNumber.js';
import { getISTDateKey, getISTDayStart, msUntilNextISTMidnight } from '../dayBoundary.js';
import { normalizeReferralCode, generateReferralId } from '../referral.js';
import { calculateDistance, areCoordinatesValid, formatDistance } from '../distanceCalculator.js';
import { validateMessageContent } from '../contentModeration.js';
import User from '../../models/User.js';
import Transaction from '../../models/Transaction.js';

describe('phone normalization', () => {
    test.each(['9876543210', '919876543210', '+91 98765-43210'])('normalizes %s', phone => {
        expect(normalizePhoneNumber(phone)).toBe('919876543210');
    });
    test('allows a local phone starting with 91', () => expect(normalizePhoneNumber('9123456789')).toBe('919123456789'));
    test.each(['', '123', '91919876543210', '441234567890', null, 9876543210])('rejects malformed phone %s as a client error', phone => {
        expect(isValidIndianPhoneNumber(phone)).toBe(false);
        try { normalizePhoneNumber(phone); throw new Error('expected rejection'); }
        catch (error) { expect(error.statusCode).toBe(400); }
    });
});

describe('daily boundaries, referrals, discovery, moderation', () => {
    test('daily reset uses IST rather than host timezone', () => {
        const date = new Date('2026-11-30T18:29:59Z');
        expect(getISTDateKey(date)).toBe('2026-11-30');
        expect(msUntilNextISTMidnight(date)).toBe(1000);
        expect(getISTDayStart(new Date('2026-11-30T18:30:00Z')).toISOString()).toBe('2026-11-30T18:30:00.000Z');
    });
    test('referrals ignore whitespace/case', () => {
        expect(normalizeReferralCode(' user a1 b2 ')).toBe('USERA1B2');
        expect(normalizeReferralCode(null)).toBe('');
        expect(generateReferralId()).toMatch(/^USER[A-Z0-9]+$/);
    });
    test('discovery coordinates and privacy distance buckets', () => {
        expect(areCoordinatesValid(0, 0)).toBe(false);
        expect(areCoordinatesValid(91, 72)).toBe(false);
        expect(areCoordinatesValid(19, 72)).toBe(true);
        expect(calculateDistance({ lat: 19, lng: 72 }, { lat: 19, lng: 72 })).toBe(0);
        expect(formatDistance(3)).toBe('5 km');
        expect(formatDistance(100)).toBe('50+ km');
    });
    test.each(['9876543210', '9-8-7-6-5', '९८७६५', 'nine eight seven six five'])('moderation blocks contact sharing %s', content => {
        expect(validateMessageContent(content)).toMatchObject({ isValid: false, reason: 'phone_number' });
    });
    test('moderation allows regular conversation and four-digit numbers', () => {
        expect(validateMessageContent('Hello, see you at 1234')).toMatchObject({ isValid: true });
    });
});

describe('model constraints', () => {
    test('user role and nonnegative wallet balance are enforced', async () => {
        await expect(new User({ phoneNumber: '919876543210', role: 'superuser', coinBalance: -1 }).validate()).rejects.toThrow();
    });
    test('transactions reject negative amounts', async () => {
        await expect(new Transaction({ userId: '507f1f77bcf86cd799439011', type: 'bonus', direction: 'credit', amountCoins: -10 }).validate()).rejects.toThrow();
    });
});
