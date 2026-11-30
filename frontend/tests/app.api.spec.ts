import { test, expect } from '@playwright/test';
import { io } from 'socket.io-client';
import { LEGAL_VERSION } from '../src/core/content/legalDocuments';
import { API, phones, newPhone, authHeader, verify } from './helpers';

const details = { name: 'API Customer', role: 'male', dateOfBirth: '2000-01-01', acceptedLegal: true, termsVersion: LEGAL_VERSION, privacyVersion: LEGAL_VERSION };

test('health, unknown routes, and all protected API families', async ({ request }) => {
  expect((await request.get(`${API}/health`)).status()).toBe(200);
  expect((await request.get(`${API}/api/not-a-route`)).status()).toBe(404);
  for (const path of ['/users/me', '/admin/users', '/wallet/balance', '/chat/chats', '/rewards/daily/check', '/tasks', '/support', '/fcm/tokens']) {
    expect((await request.get(`${API}/api${path}`)).status(), path).toBe(401);
  }
});

test('new phone OTP, abandoned signup, required details/consent, one-time bonus and subsequent login', async ({ request }) => {
  const phone = newPhone();
  const first = await verify(request, phone);
  expect(first.token).toBeUndefined();
  expect(first.data).toMatchObject({ onboardingRequired: true, returningSignup: false });
  let state = await (await request.get(`${API}/__test/state/${phone}`)).json();
  expect(state).toMatchObject({ user: null, pending: true, bonuses: 0 });
  const resumed = await verify(request, phone);
  expect(resumed.data.returningSignup).toBe(true);
  const headers = authHeader(resumed.data.onboardingToken);
  expect((await request.get(`${API}/api/users/me`, { headers })).status()).toBe(401);
  for (const field of ['name', 'role', 'dateOfBirth', 'acceptedLegal']) {
    const data: Record<string, unknown> = { ...details };
    delete data[field];
    expect((await request.post(`${API}/api/auth/signup-complete`, { headers, data })).status(), field).toBe(400);
  }
  const response = await request.post(`${API}/api/auth/signup-complete`, { headers, data: details });
  expect(response.status(), await response.text()).toBe(201);
  const { token, data: { user } } = await response.json();
  expect(user.coinBalance).toBe(20);
  expect(user.profile.dateOfBirth).toContain('2000-01-01');
  expect(user.legalConsent).toBeUndefined();
  expect(user.signupCompletedAt).toBeTruthy();
  state = await (await request.get(`${API}/__test/state/${phone}`)).json();
  expect(state).toMatchObject({ pending: false, bonuses: 1 });
  expect(state.user.legalConsent).toMatchObject({ termsAccepted: true, privacyAccepted: true, termsVersion: LEGAL_VERSION, privacyVersion: LEGAL_VERSION });
  expect((await request.post(`${API}/api/auth/signup-complete`, { headers, data: details })).status()).toBe(400);
  const reward = await (await request.post(`${API}/api/rewards/daily/claim`, { headers: authHeader(token) })).json();
  expect(reward.data.claimed).toBe(false);
  const login = await verify(request, phone);
  expect(login.data.user._id).toBe(user._id);
  expect(login.data.user.coinBalance).toBe(20);
});

test('female requires Aadhaar and keeps existing verification flow without male bonus', async ({ request }) => {
  const phone = newPhone();
  const result = await verify(request, phone);
  const headers = authHeader(result.data.onboardingToken);
  const data = { ...details, role: 'female' };
  expect((await request.post(`${API}/api/auth/signup-complete`, { headers, data })).status()).toBe(400);
  const response = await request.post(`${API}/api/auth/signup-complete`, { headers, data: { ...data, aadhaarCardUrl: 'https://example.test/aadhaar.png' } });
  expect(response.status(), await response.text()).toBe(201);
  expect((await response.json()).data.user).toMatchObject({ role: 'female', isVerified: true, approvalStatus: 'approved', coinBalance: 0 });
});

test('invalid OTP and replayed OTP are rejected', async ({ request }) => {
  const phone = newPhone();
  await request.post(`${API}/api/auth/login-request`, { data: { phoneNumber: phone } });
  expect((await request.post(`${API}/api/auth/login-verify`, { data: { phoneNumber: phone, otp: 'wrong' } })).status()).toBe(400);
  const { otp } = await (await request.get(`${API}/__test/otp/${phone}`)).json();
  expect((await request.post(`${API}/api/auth/login-verify`, { data: { phoneNumber: phone, otp } })).status()).toBe(200);
  expect((await request.post(`${API}/api/auth/login-verify`, { data: { phoneNumber: phone, otp } })).status()).toBe(400);
});

for (const role of ['male', 'female', 'admin'] as const) {
  test(`${role}: authenticated API smoke and role restrictions`, async ({ request }) => {
    const { token } = await verify(request, phones[role]);
    const headers = authHeader(token);
    const paths = role === 'admin'
      ? ['/admin/dashboard/stats', '/admin/users', '/admin/females/pending', '/admin/transactions', '/admin/referrals', '/admin/support-tickets', '/admin/settings', '/admin/tasks', '/admin/reports', '/admin/faqs', '/admin/ai-companions', '/wallet/admin/coin-plans', '/wallet/admin/payout-slabs', '/wallet/admin/withdrawals']
      : ['/users/me', '/users/config', '/users/me/stats', '/users/faqs', '/users/block-list', '/wallet/balance', '/wallet/transactions', '/wallet/coin-plans', '/chat/chats', '/chat/gifts', '/support', ...(role === 'male' ? ['/users/discover', '/users/male/leaderboard', '/wallet/referrals', '/tasks', '/rewards/daily/check'] : ['/users/female/dashboard', '/users/female/dashboard/earnings', '/users/female/dashboard/stats', '/users/female/dashboard/chats', '/users/female/auto-messages', '/wallet/earnings-summary', '/wallet/withdrawals'])];
    for (const path of paths) {
      const response = await request.get(`${API}/api${path}`, { headers });
      expect(response.status(), `${role} ${path}: ${await response.text()}`).toBe(200);
    }
    if (role !== 'admin') expect((await request.get(`${API}/api/admin/users`, { headers })).status()).toBe(403);
    if (role === 'male') expect((await request.get(`${API}/api/users/female/dashboard`, { headers })).status()).toBe(403);
    if (role === 'female') expect((await request.get(`${API}/api/tasks`, { headers })).status()).toBe(403);
  });
}

test('support conversation ownership and admin response', async ({ request }) => {
  const male = await verify(request, phones.male);
  const female = await verify(request, phones.female);
  const admin = await verify(request, phones.admin);
  const created = await request.post(`${API}/api/support`, { headers: authHeader(male.token), data: { subject: 'Test support', message: 'Please help with my profile', category: 'other' } });
  expect(created.status()).toBe(201);
  const id = (await created.json()).data.ticket._id;
  expect((await request.get(`${API}/api/support/${id}`, { headers: authHeader(female.token) })).status()).toBe(403);
  expect((await request.post(`${API}/api/admin/support-tickets/${id}/messages`, { headers: authHeader(admin.token), data: { message: 'We can help' } })).status()).toBe(201);
  const thread = await request.get(`${API}/api/support/${id}`, { headers: authHeader(male.token) });
  expect((await thread.json()).data.messages).toHaveLength(2);
});

test('chat creation, text messaging and moderation', async ({ request }) => {
  const male = await verify(request, phones.male);
  const female = await verify(request, phones.female);
  const headers = authHeader(male.token);
  const created = await request.post(`${API}/api/chat/chats`, { headers, data: { otherUserId: female.data.user._id } });
  expect(created.status(), await created.text()).toBe(200);
  const chatId = (await created.json()).data.chat._id;
  const sent = await request.post(`${API}/api/chat/messages`, { headers, data: { chatId, content: 'Hello, how are you today?' } });
  expect(sent.status(), await sent.text()).toBe(201);
  const blocked = await request.post(`${API}/api/chat/messages`, { headers, data: { chatId, content: 'Call 9876543210' } });
  expect(blocked.status()).toBe(400);
  const messages = await request.get(`${API}/api/chat/chats/${chatId}/messages`, { headers: authHeader(female.token) });
  expect(messages.status()).toBe(200);
  expect((await messages.json()).data.messages.length).toBeGreaterThan(0);
});

test('phone input validation returns client errors', async ({ request }) => {
  for (const phoneNumber of ['', '123', '91919876543210', 9876543210]) {
    const response = await request.post(`${API}/api/auth/login-request`, { data: { phoneNumber } });
    expect(response.status(), String(phoneNumber)).toBe(400);
  }
  const response = await request.post(`${API}/api/auth/login-request`, { data: { phoneNumber: '9123456789' } });
  expect(response.status()).toBe(200);
});

test('parallel signup completion grants one account and one bonus', async ({ request }) => {
  const phone = newPhone();
  const verified = await verify(request, phone);
  const headers = authHeader(verified.data.onboardingToken);
  const responses = await Promise.all([1, 2].map(() => request.post(`${API}/api/auth/signup-complete`, { headers, data: details })));
  const statuses = responses.map(r => r.status()).sort();
  expect(statuses).toEqual([201, 400]);
  const state = await (await request.get(`${API}/__test/state/${phone}`)).json();
  expect(state).toMatchObject({ pending: false, bonuses: 1, user: { coinBalance: 20 } });
});

test('wallet coin-plan administration persists changes', async ({ request }) => {
  const admin = await verify(request, phones.admin);
  const headers = authHeader(admin.token);
  const created = await request.post(`${API}/api/wallet/admin/coin-plans`, { headers, data: { name: 'Test plan', tier: 'basic', priceInINR: 99, baseCoins: 100, bonusCoins: 10 } });
  expect(created.status(), await created.text()).toBe(201);
  const id = (await created.json()).data.plan._id;
  const updated = await request.patch(`${API}/api/wallet/admin/coin-plans/${id}`, { headers, data: { bonusCoins: 20 } });
  expect(updated.status()).toBe(200);
  expect((await updated.json()).data.plan.totalCoins).toBe(120);
  expect((await request.delete(`${API}/api/wallet/admin/coin-plans/${id}`, { headers })).status()).toBe(200);
});

test('current policy versions are required even when the checkbox is accepted', async ({ request }) => {
  const phone = newPhone();
  const result = await verify(request, phone);
  const response = await request.post(`${API}/api/auth/signup-complete`, {
    headers: authHeader(result.data.onboardingToken), data: { ...details, termsVersion: 'outdated' },
  });
  expect(response.status()).toBe(400);
  expect((await response.json()).message).toMatch(/legal terms have changed/i);
  expect((await (await request.get(`${API}/__test/state/${phone}`)).json()).user).toBeNull();
});

test('Socket.IO accepts account tokens and rejects unfinished signup tokens', async ({ request }) => {
  const account = await verify(request, phones.male);
  const unfinished = await verify(request, newPhone());
  for (const [token, expected] of [[account.token, 'connected'], [unfinished.data.onboardingToken, 'Complete signup first']] as const) {
    const socket = io(API, { auth: { token }, transports: ['websocket'], reconnection: false, autoConnect: false });
    try {
      const result = await new Promise<string>((resolve, reject) => {
        const timeout = setTimeout(() => reject(new Error('Socket authentication timed out')), 5000);
        socket.once('connect', () => { clearTimeout(timeout); resolve('connected'); });
        socket.once('connect_error', error => { clearTimeout(timeout); resolve(error.message); });
        socket.connect();
      });
      expect(result).toBe(expected);
    } finally { socket.disconnect(); }
  }
});
