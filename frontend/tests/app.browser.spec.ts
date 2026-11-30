import { test, expect } from '@playwright/test';
import { API, newPhone, phones, phoneFirst, loginPage } from './helpers';

const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aF9sAAAAASUVORK5CYII=', 'base64');

test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem('user_language', 'en'));
});

test('phone-first signup requires details and one combined acceptance checkbox; abandoned signup resumes', async ({ page, request }) => {
  const phone = newPhone();
  await page.goto('/signup');
  await expect(page).toHaveURL(/login/);
  await expect(page.locator('#fullName')).toHaveCount(0);
  await phoneFirst(page, request, phone);
  await expect(page.getByRole('heading', { name: 'Complete Your Account' })).toBeVisible();
  await expect(page.getByRole('checkbox')).toHaveCount(1);
  await expect(page.getByRole('link', { name: 'Privacy Policy' })).toHaveAttribute('href', '/legal/privacy-policy');
  await expect(page.getByRole('link', { name: 'Terms & Conditions' })).toHaveAttribute('href', '/legal/terms-of-service');
  await page.reload();
  await expect(page.locator('#fullName')).toBeVisible();
  await page.context().clearCookies();
  await page.evaluate(() => localStorage.clear());
  await phoneFirst(page, request, phone);
  await expect(page.getByRole('heading', { name: 'Welcome back' })).toBeVisible();
  await page.locator('#fullName').fill('Browser Customer');
  await page.locator('#dateOfBirth').fill('2000-01-01');
  await page.locator('label').filter({ has: page.locator('input[value="male"]') }).click();
  // Missing acceptance must keep the customer on signup, without an account.
  await page.getByRole('button', { name: /^Create Account/ }).click();
  await expect(page).toHaveURL(/signup/);
  expect((await (await request.get(`${API}/__test/state/${phone}`)).json()).user).toBeNull();
  await page.getByRole('checkbox').check();
  await page.getByRole('button', { name: /^Create Account/ }).click();
  await expect(page).toHaveURL(/male\/dashboard/);
  const state = await (await request.get(`${API}/__test/state/${phone}`)).json();
  expect(state).toMatchObject({ bonuses: 1, pending: false, user: { coinBalance: 20, role: 'male' } });
  expect(state.user.profile.photos).toHaveLength(0);
});

test('female signup enforces Aadhaar while profile photo stays optional', async ({ page, request }) => {
  const phone = newPhone();
  await phoneFirst(page, request, phone);
  await page.locator('#fullName').fill('Female Browser Customer');
  await page.locator('#dateOfBirth').fill('2000-01-01');
  await page.locator('label').filter({ has: page.locator('input[value="female"]') }).click();
  await page.getByRole('checkbox').check();
  await page.getByRole('button', { name: /^Create Account/ }).click();
  await expect(page.getByText('Aadhaar verification is required for female users', { exact: true })).toBeVisible();
  await page.locator('input[type="file"]').nth(1).setInputFiles({ name: 'aadhaar.png', mimeType: 'image/png', buffer: png });
  await page.getByRole('button', { name: /^Create Account/ }).click();
  await expect(page).toHaveURL(/female\/dashboard/);
  const state = await (await request.get(`${API}/__test/state/${phone}`)).json();
  expect(state.user).toMatchObject({ role: 'female', approvalStatus: 'approved', coinBalance: 0 });
});

test('existing customer signs in directly after OTP', async ({ page, request }) => {
  await phoneFirst(page, request, phones.male);
  await expect(page).toHaveURL(/male\/dashboard/);
  await expect(page.locator('#fullName')).toHaveCount(0);
});

test('legal documents and guest route protection', async ({ page }) => {
  for (const slug of ['privacy-policy', 'terms-of-service', 'community-guidelines', 'platform-rules']) {
    await page.goto(`/legal/${slug}`);
    await expect(page.locator('h1')).toBeVisible();
  }
  for (const path of ['/male/wallet', '/female/earnings', '/admin/users']) {
    await page.goto(path);
    await expect(page).toHaveURL(/login/);
  }
});

const routes = {
  male: ['dashboard', 'discover', 'chats', 'wallet', 'buy-coins', 'notifications', 'purchase-history', 'payment', 'my-profile', 'edit-profile', 'gifts', 'badges', 'referral', 'settings', 'faqs', 'leaderboard', 'level', 'tasks', 'support'],
  female: ['dashboard', 'chats', 'earnings', 'withdrawal', 'auto-messages', 'my-profile', 'edit-profile', 'notifications', 'settings', 'faqs', 'support'],
  admin: ['dashboard', 'users', 'female-approval', 'withdrawals', 'coin-economy', 'transactions', 'referrals', 'tasks', 'reports', 'support-tickets', 'settings', 'faqs', 'ai-companions'],
};
for (const role of ['male', 'female', 'admin'] as const) {
  test(`${role}: all main screens load without runtime or server errors`, async ({ page, request }) => {
    test.setTimeout(180000);
    const errors: string[] = [];
    page.on('pageerror', error => errors.push(error.message));
    page.on('response', response => {
      if (response.url().startsWith(`${API}/api`) && response.status() >= 500) errors.push(`${response.status()} ${response.url()}`);
    });
    await loginPage(page, request, role);
    for (const route of routes[role]) {
      await page.goto(`/${role}/${route}`);
      await expect(page).toHaveURL(new RegExp(`/${role}/${route === "payment" ? "buy-coins" : route}$`));
      await expect(page.locator('body')).not.toHaveText('');
      await expect(page.getByText('Page Not Found', { exact: true })).toHaveCount(0);
      await expect(page.locator('h1, h2, h3').first()).toBeVisible();
      expect(errors, `${role}/${route}`).toEqual([]);
    }
  });
}
