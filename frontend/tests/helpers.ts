import { expect, APIRequestContext, Page } from '@playwright/test';
export const API = 'http://127.0.0.1:5107';
export const phones = { male: '919000000001', female: '919000000002', admin: '919000000003' };
export const newPhone = () => `9198${String(Date.now()).slice(-7)}${Math.floor(Math.random() * 10)}`;
export const authHeader = (token: string) => ({ Authorization: `Bearer ${token}` });
export async function verify(request: APIRequestContext, phone: string) {
  const sent = await request.post(`${API}/api/auth/login-request`, { data: { phoneNumber: phone } });
  expect(sent.status()).toBe(200);
  const { otp } = await (await request.get(`${API}/__test/otp/${phone}`)).json();
  expect(otp).toMatch(/^\d{6}$/);
  const response = await request.post(`${API}/api/auth/login-verify`, { data: { phoneNumber: phone, otp } });
  expect(response.status()).toBe(200);
  return response.json();
}
export async function loginPage(page: Page, request: APIRequestContext, role: keyof typeof phones) {
  const result = await verify(request, phones[role]);
  await page.addInitScript(({ token, user }) => {
    localStorage.setItem('user_language', 'en');
    localStorage.setItem('dil_mate_auth_token', token);
    localStorage.setItem('dil_mate_auth_timestamp', String(Date.now()));
    localStorage.setItem('dil_mate_user', JSON.stringify(user));
  }, { token: result.token, user: result.data.user });
  return result;
}
export async function phoneFirst(page: Page, request: APIRequestContext, phone: string) {
  await page.goto('/login');
  await expect(page.locator('#phone')).toBeVisible();
  const cookieChoice = page.getByRole('button', { name: 'Essential only', exact: true });
  if (await cookieChoice.isVisible()) await cookieChoice.click();
  await page.locator('#phone').fill(phone.slice(-10));
  const issued = page.waitForResponse(response => response.url().endsWith('/auth/login-request') && response.request().method() === 'POST');
  await page.getByRole('button', { name: /^Continue/ }).click();
  const mode = await (await issued).json();
  await expect(page).toHaveURL(/otp-verification/);
  if (mode.mockOtpEnabled) {
    await expect(page.getByRole('status')).toContainText('Mock OTP enabled');
    await expect(page.getByRole('status')).toContainText(mode.mockOtpCode);
  } else {
    expect(mode.mockOtpCode).toBeUndefined();
    await expect(page.getByText('Mock OTP enabled', { exact: true })).toHaveCount(0);
  }
  const { otp } = await (await request.get(`${API}/__test/otp/${phone}`)).json();
  for (const [i, digit] of [...otp].entries()) await page.locator(`#otp-${i}`).fill(digit as string);
  await page.locator('button[type="submit"]').click();
}
