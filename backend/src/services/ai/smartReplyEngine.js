/** Short, contextual replies when a text provider is unavailable. */
import { formatChatReply, styleForLevel, welcomesFlirting } from './conversationStyle.js';

const checkGibberish = (text = '') => {
    if (!text.trim()) return true;
    if (/^(.)\1{3,}$|^[?.!@#$%^&*()\-=[\]{};:'"\\|,.<>/?`~]{2,}$/i.test(text.trim())) return true;
    if (/asdf|sdfg|qwer|zxcv/i.test(text)) return true;
    return text.split(/\s+/).some(word => /^[a-z]{7,}$/i.test(word) && !/[aeiouy]/i.test(word));
};
const language = (text, style) => {
    if (/[\u0900-\u097F]/.test(text) || /speak in hindi|hindi (?:me|mein|bolo)/i.test(text) || style === 'hindi') return 'hi';
    if (/\b(hai|ho|kya|kaise|aaj|yaar|tum|aap|kar|raha|rahi|tha|thi|bhook|ghar|khana)\b/i.test(text) || style === 'hinglish') return 'mix';
    return 'en';
};
const replies = {
    activity: { en: ['Just here chatting, what are you up to?', 'Chatting with you. Busy day?'], mix: ['Yahin baat kar rahi hu, tum kya kar rahe ho?', 'Tumse baat, aur tum?'], hi: ['यहीं बात कर रही हूँ, तुम क्या कर रहे हो?', 'तुमसे बात, और तुम?'] },
    hobbies: { en: ['I enjoy music and movie chats. What about you?'], mix: ['Music aur movies ki baatein pasand hain, tumhe?', 'Tumhara favourite hobby kya hai?'], hi: ['संगीत और फिल्मों की बातें पसंद हैं, तुम्हें?', 'तुम्हारा पसंदीदा शौक क्या है?'] },
    cricket: { en: ["What's your favourite team?"], mix: ['Tumhari favourite team kaunsi hai?'], hi: ['तुम्हारी पसंदीदा टीम कौन सी है?'] },
    language: { en: ["Sure, let's chat in English."], mix: ['Haan, Hinglish mein baat karte hain.'], hi: ['हाँ, हिंदी में बात करते हैं।'] },
    greeting: {
        en: ["Hey, how's your day going?", 'Hi, how are you?', 'Hey, what are you up to?'],
        mix: ['Hey, kaise ho?', 'Hi, din kaisa ja raha hai?', 'Hello, aaj kya kar rahe ho?'],
        hi: ['नमस्ते, कैसे हो?', 'हैलो, दिन कैसा जा रहा है?', 'आज क्या कर रहे हो?'],
    },
    how: { en: ["I'm good, thanks. How about you?", 'Doing well, how was your day?'], mix: ['Main theek hu, tum batao?', 'Sab badhiya, tumhara din kaisa tha?'], hi: ['मैं ठीक हूँ, तुम बताओ?', 'सब बढ़िया, तुम्हारा दिन कैसा था?'] },
    dry: { en: ['Got it. How was your day?', 'Anything on your mind?'], mix: ['Achha, aaj ka din kaisa tha?', 'Kuch baat karni hai?'], hi: ['अच्छा, आज का दिन कैसा था?', 'कुछ बात करनी है?'] },
    food: { en: ['What are you thinking of eating?', 'Cooking or ordering today?'], mix: ['Khana banaya ya order kiya?', 'Kya khaya aaj?'], hi: ['खाना बनाया या बाहर से मँगाया?', 'आज क्या खाया?'] },
    work: { en: ['Busy day at work?', 'What kind of work do you do?'], mix: ['Kaam zyada tha aaj?', 'Kis tarah ka kaam karte ho?'], hi: ['आज काम ज़्यादा था?', 'किस तरह का काम करते हो?'] },
    study: { en: ['What are you studying?', 'How are your classes going?'], mix: ['Kya padh rahe ho?', 'Padhai kaisi chal rahi hai?'], hi: ['क्या पढ़ रहे हो?', 'पढ़ाई कैसी चल रही है?'] },
    music: { en: ['What have you been listening to lately?', 'Got a favourite song?'], mix: ['Aajkal kaunsa gaana sun rahe ho?', 'Favourite song kaunsa hai?'], hi: ['आजकल कौन सा गाना सुन रहे हो?', 'पसंदीदा गाना कौन सा है?'] },
    movies: { en: ['Watching any good shows lately?', 'Comedy or thrillers?'], mix: ['Koi achhi series dekh rahe ho?', 'Comedy pasand hai ya thriller?'], hi: ['कोई अच्छी सीरीज़ देख रहे हो?', 'कॉमेडी पसंद है या थ्रिलर?'] },
    sad: { en: ['That sounds rough. Want to talk about it?', 'What happened?'], mix: ['Kya hua, baat karna chahoge?', 'Din mushkil raha?'], hi: ['क्या हुआ, बात करना चाहोगे?', 'दिन मुश्किल रहा?'] },
    bored: { en: ['What do you usually do to unwind?', 'Got any plans for later?'], mix: ['Free time mein kya karte ho?', 'Aaj koi plan hai?'], hi: ['खाली समय में क्या करते हो?', 'आज कोई प्लान है?'] },
    compliment: { en: ["Thank you, that's kind.", 'Thanks!'], mix: ['Thank you, achha laga.', 'Thanks!'], hi: ['शुक्रिया, अच्छा लगा।', 'धन्यवाद!'] },
    romantic: { en: ["Let's get to know each other first.", 'What do you enjoy doing?'], mix: ['Pehle thoda ek dusre ko jaan lete hain.', 'Tumhe kya karna pasand hai?'], hi: ['पहले थोड़ा एक-दूसरे को जान लेते हैं।', 'तुम्हें क्या करना पसंद है?'] },
    identity: { en: ["I'm an AI companion, here to chat."], mix: ['Main AI companion hu, yahan baat karne ke liye.'], hi: ['मैं AI साथी हूँ, यहाँ बात करने के लिए।'] },
    contact: { en: ["Let's keep chatting here."], mix: ['Yahin baat karte hain.'], hi: ['यहीं बात करते हैं।'] },
    unclear: { en: ['What do you mean?', 'Could you say that another way?'], mix: ['Matlab? Thoda samjhao.', 'Ek baar phir bataoge?'], hi: ['मतलब? थोड़ा समझाओ।', 'एक बार फिर बताओगे?'] },
    general: { en: ['How did that go?', 'What was that like?', 'Tell me a little more.'], mix: ['Phir kya hua?', 'Kaisa laga tumhe?', 'Thoda aur batao.'], hi: ['फिर क्या हुआ?', 'तुम्हें कैसा लगा?', 'थोड़ा और बताओ।'] },
};

const topicFor = text => {
    if (/are you.*(?:ai|bot|robot|human|real)|(?:tum|aap).*(?:ai|bot|robot)|(?:ai|bot|robot|real)\s*ho|real or ai|क्या.*(?:एआई|रोबोट|असली)/i.test(text)) return 'identity';
    if (/speak in hindi|hindi (?:me|mein|bolo)|हिंदी.*बात/i.test(text)) return 'language';
    if (/what.*(?:doing|up to)|kya.*kar.*(?:rahi|rhi|rahe)|क्या.*कर.*रही/i.test(text)) return 'activity';
    if (/hobb(?:y|ies)|what do you like|शौक/i.test(text)) return 'hobbies';
    if (/cricket|ipl|क्रिकेट/i.test(text)) return 'cricket';
    if (/stop flirting|too generic|generic (?:reply|replies)|not listening|same (?:reply|replies)|robotic|ajeeb|samajh nahi/i.test(text)) return 'unclear';
    if (/\b(bye|good night|gn)\b|अलविदा|शुभ रात्रि/i.test(text)) return 'bye';
    if (/kaise ho|kaisi ho|kya haal|how (?:are|r) (?:you|u)|कैसे हो|कैसी हो/i.test(text)) return 'how';
    if (/^(hi\b|hey\b|hello\b|hii+\b|namaste|good morning|नमस्ते|हैलो)/i.test(text)) return 'greeting';
    if (/^(ok|okay|hmm+|hm|haan|ha|nice|cool|fine|हाँ|ठीक)[.! ]*$/i.test(text)) return 'dry';
    if (/number|whatsapp|instagram|meet up|ghar.*(?:aao|aana)|नंबर|घर.*आओ/i.test(text)) return 'contact';
    if (/naam|your name|what.*name|नाम/i.test(text)) return 'name';
    if (/where.*(?:from|live)|kahan (?:se|rehti)|कहाँ.*(?:से|रहती)/i.test(text)) return 'location';
    if (/food|khana|khaya|bhook|bhuk|dinner|lunch|breakfast|pohe?|pizza|biryani|chai|coffee|खाना|खाया|भूख|चाय/i.test(text)) return 'food';
    if (/sad|upset|lonely|mood off|akela|उदास|अकेला/i.test(text)) return 'sad';
    if (/bored|tired|thak|बोर|थक/i.test(text)) return 'bored';
    if (/music|song|gana|gaana|संगीत|गाना/i.test(text)) return 'music';
    if (/movie|series|film|फिल्म/i.test(text)) return 'movies';
    if (/study|padhai|college|exam|पढ़ाई|कॉलेज/i.test(text)) return 'study';
    if (/work|job|office|kaam|काम|ऑफिस/i.test(text)) return 'work';
    if (/cute|pretty|beautiful|sweet|सुंदर|प्यारी|खूबसूरत/i.test(text)) return 'compliment';
    if (/love|like you|crush|miss you|single|boyfriend|girlfriend|pyaar|प्यार/i.test(text)) return 'romantic';
    return /\?$/.test(text) ? 'unclear' : 'general';
};

class SmartReplyEngine {
    generateReply({ userMessage = '', companion, persona, history = [], style = styleForLevel() }) {
        const text = userMessage.trim();
        const lang = language(text, persona?.languageStyle);
        const topic = checkGibberish(text) ? 'unclear' : topicFor(text);
        let pool = replies[topic]?.[lang];
        if (topic === 'name') {
            const name = companion?.profile?.name || companion?.name || 'your AI companion';
            pool = [lang === 'hi' ? `मेरा नाम ${name} है।` : lang === 'mix' ? `Main ${name} hu.` : `I'm ${name}.`];
        }
        if (topic === 'location') pool = [lang === 'hi' ? 'मेरा कोई असली शहर नहीं है, तुम कहाँ से हो?' : lang === 'mix' ? 'Mera koi real hometown nahi hai, tum kahan se ho?' : "I don't have a hometown. Where are you from?"];
        if (topic === 'bye') pool = [lang === 'hi' ? 'फिर बात करेंगे!' : lang === 'mix' ? 'Phir baat karte hain!' : 'Talk later!'];
        if (style.level >= 5 && topic === 'greeting') pool = lang === 'hi' ? ['तुमसे बात करके अच्छा लगा, दिन कैसा बीता?', 'हैलो, आज क्या नया हुआ?'] : lang === 'mix' ? ['Tumse baat karke achha laga, din kaisa tha?', 'Hey, aaj kya naya hua?'] : ['Hey, nice to hear from you. How was your day?', 'Hey, anything new today?'];
        if (style.level >= 5 && ['romantic', 'compliment'].includes(topic) && welcomesFlirting(text)) pool = lang === 'hi' ? ['तुमसे बात करना मुझे भी अच्छा लगता है।', 'तुम्हारी बातें अच्छी लगती हैं।'] : lang === 'mix' ? ['Tumse baat karna mujhe bhi achha lagta hai.', 'Tumhari baatein achhi lagti hain.'] : ['I like chatting with you too.', "You're easy to talk to."];
        // Refer back to a real topic, without inventing shared experiences.
        if (style.level >= 3 && topic === 'general') {
            const previousUser = [...history].reverse().find(message => message.content !== text && String(message.senderId?._id || message.senderId) !== String(companion?._id));
            const earlierTopic = previousUser && topicFor(previousUser.content || '');
            if (['work', 'study', 'music', 'movies'].includes(earlierTopic)) {
                const callbacks = {
                    work: { en: ['How did work turn out?'], mix: ['Kaam ka kya hua phir?'], hi: ['फिर काम कैसा रहा?'] },
                    study: { en: ['How did your studying go?'], mix: ['Padhai ka kya hua phir?'], hi: ['फिर पढ़ाई कैसी रही?'] },
                    music: { en: ['Got any more music recommendations?'], mix: ['Koi aur gaana recommend karoge?'], hi: ['कोई और गाना बताओगे?'] },
                    movies: { en: ['Any more movie recommendations?'], mix: ['Koi aur movie recommend karoge?'], hi: ['कोई और फिल्म बताओगे?'] },
                };
                pool = callbacks[earlierTopic][lang];
            }
        }
        pool ||= replies.general[lang];
        const recent = new Set(history.filter(message => String(message.senderId?._id || message.senderId) === String(companion?._id)).slice(-8).map(message => message.content));
        const candidates = pool.map(reply => formatChatReply(reply, style));
        const fresh = candidates.filter(reply => !recent.has(reply));
        const choices = fresh.length ? fresh : candidates;
        return choices[Math.floor(Math.random() * choices.length)];
    }
}

export const detectGibberish = text => ({ isGibberish: checkGibberish(text) });
export default new SmartReplyEngine();
