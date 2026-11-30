import { jest, beforeEach, afterAll, test, expect } from '@jest/globals';
import { IDLE_TIMEOUT_MS, awayReplyDelay, availabilityAction } from '../../src/services/ai/aiAvailabilityPolicy.js';

const env = { ...process.env };
beforeEach(() => { delete process.env.AI_AWAY_REPLY_MIN_SECONDS; delete process.env.AI_AWAY_REPLY_MAX_SECONDS; });
afterAll(() => { process.env = env; });
const now = new Date('2026-11-30T12:00:00Z');

test('default away replies vary between one and five minutes', () => {
    expect(awayReplyDelay(() => 0)).toBe(60000);
    expect(awayReplyDelay(() => 1)).toBe(300000);
    expect(awayReplyDelay(() => 0.5)).toBe(180000);
});
test('explicit test settings permit fast deterministic integration tests', () => {
    process.env.AI_AWAY_REPLY_MIN_SECONDS = '0'; process.env.AI_AWAY_REPLY_MAX_SECONDS = '0';
    expect(awayReplyDelay()).toBe(0);
});
test('away companion waits for its persisted wake-up deadline', () => {
    expect(availabilityAction({ isOnline: false, aiPresenceWakeAt: new Date(now.getTime() + 60000) }, now)).toBe('wait');
    expect(availabilityAction({ isOnline: false, aiPresenceWakeAt: now }, now)).toBe('available');
});
test('ongoing messages protect availability from background toggles', () => {
    expect(availabilityAction({ isOnline: true, aiLastUserMessageAt: now, aiPresenceActiveUntil: new Date(now.getTime() + IDLE_TIMEOUT_MS), aiPresenceNextAt: new Date(0) }, now)).toBe('wait');
});
test('five minutes of male inactivity ends an active conversation session', () => {
    expect(availabilityAction({ isOnline: true, aiLastUserMessageAt: new Date(now.getTime() - IDLE_TIMEOUT_MS), aiPresenceActiveUntil: now, aiPresenceNextAt: new Date(now.getTime() + 60000) }, now)).toBe('away');
});
test('background availability cycles independently for idle AI profiles', () => {
    expect(availabilityAction({ isOnline: false, aiPresenceNextAt: now }, now)).toBe('available');
    expect(availabilityAction({ isOnline: true, aiPresenceNextAt: now }, now)).toBe('away');
    expect(availabilityAction({ isOnline: false }, now)).toBe('initialize');
});

const user = { findOne: jest.fn(), findById: jest.fn(), updateOne: jest.fn(), findOneAndUpdate: jest.fn() };
jest.unstable_mockModule('../../src/models/User.js', () => ({ default: user }));
jest.unstable_mockModule('../../src/models/AppSettings.js', () => ({ default: { getSettings: async () => ({}) } }));
const { default: availability } = await import('../../src/services/ai/aiAvailabilityService.js');
const lean = value => ({ select: () => ({ lean: async () => value }) });

test('new male messages renew the five-minute lease in persistent storage', async () => {
    user.findOneAndUpdate.mockReturnValue(lean({ _id: 'ai', isOnline: true }));
    user.updateOne.mockResolvedValue({});
    expect(await availability.noteUserMessage('ai', now)).toEqual({ available: true });
    expect(user.findOneAndUpdate).toHaveBeenCalledWith(expect.objectContaining({ isAiCompanion: true }), expect.objectContaining({
        $max: { aiPresenceActiveUntil: new Date(now.getTime() + IDLE_TIMEOUT_MS), aiPresenceNextAt: new Date(now.getTime() + IDLE_TIMEOUT_MS) },
        $set: { aiLastUserMessageAt: now },
    }), { new: true });
});
test('repeated messages keep the earlier stored wake-up time', async () => {
    const earlier = new Date(now.getTime() + 60000);
    user.findOneAndUpdate.mockReturnValue(lean({ _id: 'ai', isOnline: false }));
    user.findById.mockReturnValue(lean({ aiPresenceWakeAt: earlier }));
    expect(await availability.noteUserMessage('ai', now)).toEqual({ available: false, runAt: earlier });
});
test('availability transitions only target AI accounts', async () => {
    user.findOneAndUpdate.mockReturnValue({ lean: async () => null });
    await availability.markAvailable('ai', now);
    expect(user.findOneAndUpdate).toHaveBeenLastCalledWith(expect.objectContaining({ _id: 'ai', isAiCompanion: true }), expect.anything(), expect.anything());
    await availability.markAway('ai', now);
    expect(user.findOneAndUpdate).toHaveBeenLastCalledWith(expect.objectContaining({ _id: 'ai', isAiCompanion: true }), expect.anything(), expect.anything());
});
