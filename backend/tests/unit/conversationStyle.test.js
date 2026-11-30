import { getConversationStyle, styleForLevel, formatChatReply, cleanGeneratedReply, buildSystemInstruction } from '../../src/services/ai/conversationStyle.js';
import smartReplyEngine from '../../src/services/ai/smartReplyEngine.js';

const companion = { _id: 'ai', profile: { name: 'Ishita' } };

describe('AI conversation progression', () => {
    test.each([[0, 1, 'new'], [2, 2, 'new'], [5, 3, 'friendly'], [18, 5, 'warm'], [86, 8, 'close']])('male points %s use level %s (%s)', (points, level, stage) => {
        const style = getConversationStyle({ intimacyLevel: 10, totalMessageCount: 999, messageCountByUser: { male: points, ai: 999 } }, 'male');
        expect(style).toMatchObject({ level, stage });
    });
    test('accepts Mongoose maps and never counts AI replies toward familiarity', () => {
        expect(getConversationStyle({ messageCountByUser: new Map([['male', 2], ['ai', 100]]) }, 'male').level).toBe(2);
        expect(getConversationStyle({}, 'male').level).toBe(1);
    });
    test.each([1, 3, 5, 8])('output is bounded at level %s, including Hindi and emojis', level => {
        const style = styleForLevel(level);
        for (const text of ['Hello there '.repeat(100), 'कैसे हो '.repeat(100), 'Hi 😊😉❤️. How are you? Another sentence. More.']) {
            const reply = formatChatReply(text, style);
            expect(reply.length).toBeLessThanOrEqual(style.maxChars);
            expect(reply.split(/\s+/).length).toBeLessThanOrEqual(style.maxWords);
            expect((reply.match(/[.!?।]+/g) || []).length).toBeLessThanOrEqual(style.maxSentences);
        }
    });
    test('rejects early seduction and false human claims rather than rewriting AI identity', () => {
        const early = styleForLevel(1);
        expect(cleanGeneratedReply('Hey handsome, I was waiting for you ❤️', 'Ishita', early)).toBe('');
        expect(cleanGeneratedReply("I'm a real human girl", 'Ishita', early)).toBe('');
        expect(cleanGeneratedReply("I'm an AI companion, here to chat.", 'Ishita', early)).toContain('AI companion');
        expect(cleanGeneratedReply('Ishita: "How was your day?"', 'Ishita', early)).toBe('How was your day?');
    });
    test('token-truncated provider responses are discarded instead of sending unfinished phrases', () => {
        expect(cleanGeneratedReply('Main bilkul', 'Ishita', styleForLevel(1), 'hi', 'MAX_TOKENS')).toBe('');
        expect(cleanGeneratedReply('I was just', 'Ishita', styleForLevel(1), 'hi', 'length')).toBe('');
    });
    test('higher levels still require a welcoming message before flirting', () => {
        const close = styleForLevel(8);
        expect(cleanGeneratedReply('You make me blush.', 'Ishita', close, 'I had a tough day')).toBe('');
        expect(cleanGeneratedReply('You make me blush.', 'Ishita', close, "You're cute")).toBeTruthy();
        expect(cleanGeneratedReply('You make me blush.', 'Ishita', close, "Don't flirt")).toBe('');
    });
    test('system instruction limits even a strongly romantic saved persona', () => {
        const prompt = buildSystemInstruction(companion, { personality: 'Deeply romantic' }, {}, 'Speak English.', styleForLevel(1));
        expect(prompt).toContain('No flirting');
        expect(prompt).toContain('at most 12 words');
        expect(prompt).toContain('Never claim to be human');
        expect(prompt).toContain('Answer the latest message directly');
    });
    test('fallback remains casual at the beginning and warmer later', () => {
        const early = smartReplyEngine.generateReply({ userMessage: 'hi', companion, persona: { languageStyle: 'english' } });
        const warm = smartReplyEngine.generateReply({ userMessage: "I like you", companion, persona: { languageStyle: 'english' }, style: styleForLevel(6) });
        expect(early).not.toMatch(/love|miss|handsome|blush|❤️|😉|🙈/i);
        expect(warm).toMatch(/chatting|talk to/);
    });
    test('does not shame short replies or imply a real-world meetup', () => {
        const reply = smartReplyEngine.generateReply({ userMessage: 'ok', companion });
        expect(reply).not.toMatch(/sirf itna|just that|chhote reply/i);
        expect(smartReplyEngine.generateReply({ userMessage: 'mere ghar aana', companion })).not.toMatch(/phir dekhenge|kya banaoge/i);
    });
    test('friendly levels recall a real earlier topic without invented memories', () => {
        const reply = smartReplyEngine.generateReply({
            userMessage: 'It was fine', companion, persona: { languageStyle: 'english' }, style: styleForLevel(4),
            history: [{ senderId: 'male', content: 'I was busy at work' }, { senderId: 'male', content: 'It was fine' }],
        });
        expect(reply).toBe('How did work turn out?');
    });
    test('avoids repeating an available recent companion reply', () => {
        const history = [{ senderId: 'ai', content: 'Hi, how are you?' }, { senderId: 'ai', content: 'Hey, what are you up to?' }];
        const reply = smartReplyEngine.generateReply({ userMessage: 'hi', companion, history, persona: { languageStyle: 'english' } });
        expect(reply).toBe("Hey, how's your day going?");
    });
});
