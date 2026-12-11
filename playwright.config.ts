// SPDX-License-Identifier: AGPL-3.0-only
// End-to-end tests run against the compiled backend (`node dist/index.js`),
// which serves the built SPA from dist/web. The webServer boots on a
// fresh SQLite database in .e2e/ (wiped as part of the startup command) and
// the globalSetup seeds deterministic fixtures. No external services are
// required; the worker and scheduler are disabled.
import { defineConfig, devices } from '@playwright/test';

const PORT = 3100;
const BASE_URL = `http://127.0.0.1:${PORT}`;

export default defineConfig({
  testDir: './e2e',
  // The Cloud acceptance specs live in e2e/cloud and run against the
  // Cloud stack (PostgreSQL, RLS, the api/worker/scheduler), not against
  // the SQLite instance this configuration boots: they have their own
  // project (playwright.cloud.config.ts) and their own lifecycle. Without
  // this exclusion they would be collected here and fail on a missing
  // fixture.
  testIgnore: '**/cloud/**',
  globalSetup: './e2e/global-setup.ts',
  fullyParallel: false,
  workers: 1,
  retries: process.env.CI ? 2 : 0,
  timeout: 60_000,
  expect: { timeout: 10_000 },
  reporter: [['list'], ['html', { open: 'never' }]],
  use: {
    baseURL: BASE_URL,
    // The responseCache middleware sets `Cache-Control: private, max-age=60`
    // on GET responses, which would make the browser serve stale onboarding /
    // portfolio state right after a spec mutates it via the API. Force
    // revalidation so the SPA always observes fresh server state.
    extraHTTPHeaders: { 'Cache-Control': 'no-cache' },
    trace: 'on-first-retry',
    screenshot: 'only-on-failure',
  },
  // The mobile shell has its own device project (ADR-0114) instead of a
  // per-file viewport override: the desktop specs keep their 1280 px contract.
  projects: [
    {
      name: 'chromium',
      use: { ...devices['Desktop Chrome'] },
      // A project-level testIgnore replaces the top-level one: repeat cloud/.
      testIgnore: [
        '**/cloud/**',
        '**/11-mobile.spec.ts',
        '**/12-mobile-a11y.spec.ts',
        '**/13-mobile-push.spec.ts',
      ],
    },
    {
      name: 'mobile',
      // Pixel 5 keeps the mobile project on Chromium: WebKit needs a second
      // browser download and the shell is verified on the same engine as the
      // rest of the suite. iOS layout is a Phase C store concern.
      use: { ...devices['Pixel 5'] },
      testMatch: ['**/11-mobile.spec.ts', '**/12-mobile-a11y.spec.ts', '**/13-mobile-push.spec.ts'],
    },
  ],
  webServer: {
    command: 'node scripts/e2e-wipe.mjs && node dist/index.js',
    url: `${BASE_URL}/api/health`,
    reuseExistingServer: !process.env.CI,
    timeout: 120_000,
    env: {
      PORT: String(PORT),
      HOST: '127.0.0.1',
      DATABASE_PATH: './.e2e/dominus-e2e.db',
      // Backups stay inside the wiped E2E directory: ./data may be root-owned
      // after a Docker step in CI, which made the pre-migration backup fail.
      BACKUP_DIR: './.e2e/backup',
      // One IP runs the whole suite: the production per-IP limits would turn
      // /public/legal into a 429 halfway through and the pages would render
      // without their deployment facts.
      PUBLIC_RATE_LIMIT_MAX: '10000',
      POST_RATE_LIMIT_MAX: '10000',
      PER_DOMAIN_RATE_LIMIT_MAX: '10000',
      API_KEYS: 'admin=sk-e2e-test-key',
      WORKER_ENABLED: 'false',
      SCHEDULER_ENABLED: 'false',
      // No Unbound sidecar available to the test runner — boot on the
      // native node:dns fallback (unvalidated DNSSEC is fine for E2E fixtures).
      DNS_UNBOUND_ENABLED: 'false',
      // The suite performs hundreds of API calls in seconds; disable the
      // general API rate limiters (guarded by RATE_LIMIT_MAX > 0). Config
      // validation only allows 0 under NODE_ENV=development.
      NODE_ENV: 'development',
      RATE_LIMIT_MAX: '0',
      LOG_LEVEL: 'warn',
      FRONTEND_DIST_PATH: './dist/web',
    },
  },
});
