import { test, expect } from '@playwright/test';
import { API, authHeader, loginPage } from './helpers';

test('labelled AI availability updates live before replies and after inactivity', async ({ page, request }) => {
  const account = await loginPage(page, request, 'male');
  await page.addInitScript(() => localStorage.setItem('ai_companion_notice_ack', '1'));
  const headers = authHeader(account.token);
  const ai = (await (await request.get(`${API}/__test/state/919000000004`)).json()).user;
  await request.post(`${API}/__test/ai-idle/${ai._id}`);
  const chat = await (await request.post(`${API}/api/chat/chats`, { headers, data: { otherUserId: ai._id } })).json();
  const walletReady = page.waitForResponse(response => response.url().includes('/wallet/balance') && response.status() === 200);
  await page.goto(`/male/chat/${chat.data.chat._id}`);
  const cookies = page.getByRole('button', { name: 'Essential only', exact: true });
  if (await cookies.isVisible()) await cookies.click();
  await expect(page.getByText('AI away', { exact: true }).first()).toBeVisible();
  await expect(page.getByLabel('AI companion', { exact: true }).first()).toBeVisible();
  await expect(page.getByText("You're chatting with an AI companion, not a real person.")).toBeVisible();
  await walletReady;
  await page.getByRole('textbox').fill('Hello, how was your day?');
  await page.getByRole('textbox').press('Enter');
  await expect(page.getByText('AI available', { exact: true }).first()).toBeVisible({ timeout: 15000 });
  // Complete the reply before advancing the idle clock (availability is
  // deliberately published before typing and message delivery).
  await expect.poll(async () => {
    const history = await (await request.get(`${API}/api/chat/chats/${chat.data.chat._id}/messages`, { headers })).json();
    return history.data.messages.some((message: any) => message.aiGenerated === 'reply');
  }, { timeout: 15000 }).toBe(true);
  // A fresh status lookup/page reload must not revert the AI to offline.
  const reconnected = page.waitForEvent('console', message => message.text().includes('Socket connected:'));
  await page.reload();
  await reconnected;
  await expect(page.getByText('AI available', { exact: true }).first()).toBeVisible();
  await request.post(`${API}/__test/ai-idle/${ai._id}`);
  await expect(page.getByText('AI away', { exact: true }).first()).toBeVisible();
});
