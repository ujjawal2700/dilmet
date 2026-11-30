import { defineConfig, devices } from '@playwright/test';

export default defineConfig({
  testDir: './tests',
  timeout: 45000,
  expect: { timeout: 10000 },
  workers: 1,
  fullyParallel: false,
  reporter: [['list']],
  outputDir: 'test-results',
  use: { baseURL: 'http://127.0.0.1:4174', trace: 'retain-on-failure', screenshot: 'only-on-failure' },
  projects: [
    { name: 'api', testMatch: '**/*.api.spec.ts' },
    { name: 'desktop', testMatch: '**/*.browser.spec.ts', use: { ...devices['Desktop Chrome'] } },
    { name: 'mobile', testMatch: '**/*.browser.spec.ts', use: { ...devices['iPhone 13'], defaultBrowserType: 'chromium' } },
  ],
  webServer: [
    { command: 'node ../backend/tests/server.mjs', url: 'http://127.0.0.1:5107/health', reuseExistingServer: !process.env.CI, timeout: 60000 },
    { command: process.env.TEST_PRODUCTION ? 'npm run preview -- --host 127.0.0.1 --port 4174 --strictPort' : 'VITE_API_URL=http://127.0.0.1:5107/api VITE_SOCKET_URL=http://127.0.0.1:5107 npm run dev -- --host 127.0.0.1 --port 4174 --strictPort', url: 'http://127.0.0.1:4174', reuseExistingServer: !process.env.CI, timeout: 60000 },
  ],
});
