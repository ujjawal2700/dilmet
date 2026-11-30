import { test, expect } from '@playwright/test';
import { io } from 'socket.io-client';
import { API, authHeader, phones, newPhone, verify } from './helpers';
import { LEGAL_VERSION } from '../src/core/content/legalDocuments';

const aiPhone = '919000000004';

test('male messages to AI debit configured coins; AI replies are short and free; wallet stays current', async ({ request }) => {
  const account = await verify(request, phones.male);
  const headers = authHeader(account.token);
  const ai = (await (await request.get(`${API}/__test/state/${aiPhone}`)).json()).user;
  const { data: { settings } } = await (await request.get(`${API}/api/users/config`, { headers })).json();
  const stateBefore = await (await request.get(`${API}/__test/state/${phones.male}`)).json();
  // Prime the auth cache before sending, to catch a stale wallet response.
  await request.get(`${API}/api/wallet/balance`, { headers });
  const chat = await (await request.post(`${API}/api/chat/chats`, { headers, data: { otherUserId: ai._id } })).json();
  const chatId = chat.data.chat._id;
  const content = 'Hey, how are you?';
  const cost = settings.messageCosts.costMode === 'perWord' ? settings.messageCosts.wordCosts.basic * content.trim().split(/\s+/).length : settings.messageCosts.basic;
  const sent = await request.post(`${API}/api/chat/messages`, { headers, data: { chatId, content } });
  expect(sent.status()).toBe(201);
  const result = await sent.json();
  const expectedBalance = stateBefore.user.coinBalance - cost;
  expect(result.data.newBalance).toBe(expectedBalance);
  expect((await (await request.get(`${API}/api/wallet/balance`, { headers })).json()).data.balance).toBe(expectedBalance);
  await expect.poll(async () => {
    const history = await (await request.get(`${API}/api/chat/chats/${chatId}/messages`, { headers })).json();
    return history.data.messages.some((message: any) => message.aiGenerated === 'reply');
  }, { timeout: 15000 }).toBe(true);
  const history = await (await request.get(`${API}/api/chat/chats/${chatId}/messages`, { headers })).json();
  const reply = history.data.messages.find((message: any) => message.aiGenerated === 'reply');
  expect(reply.content.length).toBeLessThanOrEqual(100);
  expect(reply.content).not.toMatch(/handsome|baby|blush|love you|miss you|❤️|😉|🙈/i);
  const stateAfter = await (await request.get(`${API}/__test/state/${phones.male}`)).json();
  expect(stateAfter.user.coinBalance).toBe(expectedBalance);
  expect(stateAfter.messageDebits.length - stateBefore.messageDebits.length).toBe(1);
  expect(stateAfter.messageDebits.at(-1).amountCoins).toBe(cost);
  const companionAfter = (await (await request.get(`${API}/__test/state/${aiPhone}`)).json()).user;
  expect(companionAfter.coinBalance).toBe(0);
  expect(new Date(companionAfter.aiPresenceActiveUntil).getTime() - new Date(companionAfter.aiLastUserMessageAt).getTime()).toBe(300000);
});

test('insufficient coins reject AI messages without charging or sending', async ({ request }) => {
  const phone = newPhone();
  const pending = await verify(request, phone);
  const response = await request.post(`${API}/api/auth/signup-complete`, {
    headers: authHeader(pending.data.onboardingToken),
    data: { name: 'Low Balance', role: 'male', dateOfBirth: '2000-01-01', acceptedLegal: true, termsVersion: LEGAL_VERSION, privacyVersion: LEGAL_VERSION },
  });
  const account = await response.json();
  const headers = authHeader(account.token);
  const ai = (await (await request.get(`${API}/__test/state/${aiPhone}`)).json()).user;
  const chat = await (await request.post(`${API}/api/chat/chats`, { headers, data: { otherUserId: ai._id } })).json();
  const chatId = chat.data.chat._id;
  const before = await (await request.get(`${API}/api/chat/chats/${chatId}/messages`, { headers })).json();
  const sent = await request.post(`${API}/api/chat/messages`, { headers, data: { chatId, content: 'Hello, how are you?' } });
  expect(sent.status()).toBe(400);
  expect((await sent.json()).message).toMatch(/insufficient coin balance/i);
  const state = await (await request.get(`${API}/__test/state/${phone}`)).json();
  expect(state.user.coinBalance).toBe(20);
  expect(state.messageDebits).toHaveLength(0);
  const after = await (await request.get(`${API}/api/chat/chats/${chatId}/messages`, { headers })).json();
  expect(after.data.messages).toHaveLength(before.data.messages.length);
});

test('AI availability precedes its reply, survives status lookup, and ends after male inactivity', async ({ request }) => {
  const account = await verify(request, phones.male);
  const headers = authHeader(account.token);
  const ai = (await (await request.get(`${API}/__test/state/${aiPhone}`)).json()).user;
  const humanBefore = (await (await request.get(`${API}/__test/state/${phones.female}`)).json()).user.isOnline;
  await request.post(`${API}/__test/ai-idle/${ai._id}`);
  const socket = io(API, { auth: { token: account.token }, transports: ['websocket'], autoConnect: false, reconnection: false });
  try {
    await new Promise<void>((resolve, reject) => { socket.once('connect', () => resolve()); socket.once('connect_error', reject); socket.connect(); });
    const events: string[] = [];
    socket.on('user:online', data => { if (data.userId === ai._id) events.push('available'); });
    socket.on('message:new', data => { if (data.message?.senderId?._id === ai._id) events.push('reply'); });
    const chat = await (await request.post(`${API}/api/chat/chats`, { headers, data: { otherUserId: ai._id } })).json();
    const sent = await request.post(`${API}/api/chat/messages`, { headers, data: { chatId: chat.data.chat._id, content: 'How was your day?' } });
    expect(sent.status()).toBe(201);
    await expect.poll(() => events, { timeout: 15000 }).toContain('reply');
    expect(events.indexOf('available')).toBeLessThan(events.indexOf('reply'));
    const status = await new Promise<any>(resolve => { socket.once('user:status:response', resolve); socket.emit('user:status:request', { targetUserId: ai._id }); });
    expect(status).toMatchObject({ isOnline: true, isAiCompanion: true });
    const idle = await (await request.post(`${API}/__test/ai-idle/${ai._id}`)).json();
    expect(idle.user.isOnline).toBe(false);
    expect((await (await request.get(`${API}/__test/state/${phones.female}`)).json()).user.isOnline).toBe(humanBefore);
  } finally { socket.disconnect(); }
});

test('idle AI companions cycle availability without changing real users', async ({ request }) => {
  const ai = (await (await request.get(`${API}/__test/state/${aiPhone}`)).json()).user;
  const humanBefore = (await (await request.get(`${API}/__test/state/${phones.female}`)).json()).user.isOnline;
  await request.post(`${API}/__test/ai-idle/${ai._id}`);
  const available = await (await request.post(`${API}/__test/ai-cycle/${ai._id}`)).json();
  expect(available.user.isOnline).toBe(true);
  const away = await (await request.post(`${API}/__test/ai-cycle/${ai._id}`)).json();
  expect(away.user.isOnline).toBe(false);
  expect(new Date(away.user.aiPresenceNextAt).getTime()).toBeGreaterThan(Date.now());
  expect((await (await request.get(`${API}/__test/state/${phones.female}`)).json()).user.isOnline).toBe(humanBefore);
});
