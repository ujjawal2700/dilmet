export const IDLE_TIMEOUT_MS = 5 * 60 * 1000;
export const randomDuration = (minSeconds, maxSeconds, random = Math.random) =>
    Math.round((minSeconds + random() * Math.max(0, maxSeconds - minSeconds)) * 1000);

export const awayReplyDelay = (random = Math.random) => {
    const value = (name, fallback) => {
        const number = Number(process.env[name]);
        return process.env[name] !== undefined && Number.isFinite(number) && number >= 0 ? number : fallback;
    };
    const min = value('AI_AWAY_REPLY_MIN_SECONDS', 60);
    return randomDuration(min, Math.max(min, value('AI_AWAY_REPLY_MAX_SECONDS', 300)), random);
};

export const availabilityAction = (user, now = new Date()) => {
    const date = value => value ? new Date(value).getTime() : null;
    const wake = date(user.aiPresenceWakeAt);
    if (wake !== null) return wake <= now.getTime() ? 'available' : 'wait';
    const lease = date(user.aiPresenceActiveUntil);
    if (user.isOnline && lease > now.getTime()) return 'wait';
    if (user.isOnline && user.aiLastUserMessageAt) return 'away';
    const next = date(user.aiPresenceNextAt);
    if (next !== null && next > now.getTime()) return 'wait';
    if (next === null) return 'initialize';
    return user.isOnline ? 'away' : 'available';
};
