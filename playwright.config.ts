import { defineConfig, devices } from '@playwright/test';

/**
 * End-to-end test of the demo script. The webServer boots the whole stack with `pnpm dev`;
 * globalSetup waits for every service.
 */
const executablePath = process.env.PW_CHROMIUM_PATH;

export default defineConfig({
  testDir: 'e2e',
  fullyParallel: false,
  workers: 1,
  forbidOnly: !!process.env.CI,
  retries: process.env.CI ? 1 : 0,
  reporter: process.env.CI ? [['list'], ['html', { open: 'never' }]] : 'list',
  use: {
    baseURL: 'http://127.0.0.1:5173',
    colorScheme: 'dark',
    trace: 'retain-on-failure',
    ...(executablePath ? { launchOptions: { executablePath } } : {}),
  },
  projects: [{ name: 'chromium', use: { ...devices['Desktop Chrome'], viewport: { width: 1600, height: 1000 } } }],
  globalSetup: './e2e/global-setup.ts',
  webServer: [
    {
      command: 'pnpm dev',
      url: 'http://127.0.0.1:5173',
      reuseExistingServer: !process.env.CI,
      timeout: 120_000,
      stdout: 'ignore',
      stderr: 'pipe',
    },
    // The admin console as a company runs it: a test OIDC provider, a proxy that takes its tokens, and
    // the console built with SSO turned on.
    {
      command: 'pnpm --filter @facet-app/test-idp start',
      url: 'http://127.0.0.1:5190/healthz',
      reuseExistingServer: !process.env.CI,
      timeout: 60_000,
      stdout: 'ignore',
      stderr: 'pipe',
    },
    {
      command: 'pnpm --filter @facet/proxy start',
      url: 'http://127.0.0.1:4300/healthz',
      reuseExistingServer: !process.env.CI,
      timeout: 60_000,
      env: {
        CORDON_IDENTITY_PROVIDER: 'oidc', CORDON_OIDC_ISSUER: 'http://127.0.0.1:5190', CORDON_OIDC_JWKS_URL: 'http://127.0.0.1:5190/jwks', CORDON_OIDC_AUDIENCE: 'cordon',
        FACET_PORT: '4300', FACET_TENANTS: 'northwind,globex', FACET_ALLOWED_ORIGINS: 'http://127.0.0.1:5181', FACET_SIGNING_KEY: '.facet/sso-signing',
        // The rest of the vendor's setup, from one file (the console's Stack page shows it).
        CORDON_STACK: '../../e2e/cordon.e2e.yaml', BILLING_SERVICE_KEY: 'billing_service_key_local_only',
        // It also serves the console itself, as the hosted control plane does (the build below writes dist-sso).
        CORDON_CONSOLE_DIR: '../../apps/console/dist-sso', CORDON_PUBLIC_URL: 'http://127.0.0.1:4300', CORDON_CONSOLE_CLIENT_ID: 'cordon-console',
      },
      stdout: 'ignore',
      stderr: 'pipe',
    },
    {
      command: 'pnpm --filter @facet-app/console exec sh -c "vite build --outDir dist-sso && vite preview --host 127.0.0.1 --port 5181 --strictPort --outDir dist-sso"',
      url: 'http://127.0.0.1:5181/',
      reuseExistingServer: !process.env.CI,
      timeout: 120_000,
      env: { VITE_CORDON_OIDC_ISSUER: 'http://127.0.0.1:5190', VITE_CORDON_OIDC_CLIENT_ID: 'cordon-console', VITE_FACET_PROXY_URL: 'http://127.0.0.1:4300' },
      stdout: 'ignore',
      stderr: 'pipe',
    },
  ],
});
