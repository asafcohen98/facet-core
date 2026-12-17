import { defineConfig, devices } from '@playwright/test';

/**
 * End-to-end tests. Each milestone adds one spec in e2e/ that proves its demo moment.
 * The webServer boots the whole stack with `pnpm dev` and waits for every service.
 */
import { services } from './e2e/services';

// Use a preinstalled Chromium when the environment provides one (e.g. a sandbox
// whose browser build does not match this @playwright/test version).
const executablePath = process.env.PW_CHROMIUM_PATH;

export default defineConfig({
  testDir: 'e2e',
  fullyParallel: true,
  forbidOnly: !!process.env.CI,
  retries: process.env.CI ? 1 : 0,
  reporter: process.env.CI ? [['list'], ['html', { open: 'never' }]] : 'list',
  use: {
    trace: 'off',
    ...(executablePath ? { launchOptions: { executablePath } } : {}),
  },
  projects: [{ name: 'chromium', use: { ...devices['Desktop Chrome'] } }],
  globalSetup: './e2e/global-setup.ts',
  // Boots the whole stack; globalSetup then waits for every service in e2e/services.ts.
  webServer: {
    command: 'pnpm dev',
    url: services[0].url,
    reuseExistingServer: !process.env.CI,
    timeout: 120_000,
    stdout: 'ignore',
    stderr: 'pipe',
  },
});
