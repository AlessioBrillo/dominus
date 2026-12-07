// SPDX-License-Identifier: AGPL-3.0-only
// Runs before the dashboard spec (numbered 03 < 05). The beforeEach resets
// the wizard to the welcome step via the API so the spec is order-independent
// and safe across retries.
import { test, expect } from '@playwright/test';
import { E2E_API_KEY, login } from './utils';

test.describe('onboarding', () => {
  test.beforeEach(async ({ page, request }) => {
    await login(page);
    const res = await request.patch('/api/v1/onboarding/state', {
      headers: { Authorization: `Bearer ${E2E_API_KEY}` },
      data: { currentStep: 'welcome' },
    });
    if (!res.ok()) {
      throw new Error(`failed to reset onboarding state: ${res.status()} ${await res.text()}`);
    }
  });

  test('a fresh install redirects to the activation wizard, starting with the portfolio', async ({
    page,
  }) => {
    await expect(page).toHaveURL(/\/onboarding/);
    await expect(page.getByRole('heading', { name: 'Get Started' })).toBeVisible();
    await expect(page.getByRole('heading', { name: 'Import your portfolio' })).toBeVisible();
    // The wizard can be left and resumed: skipping is offered, not hidden.
    await expect(page.getByRole('button', { name: /skip for now/i })).toBeVisible();
  });

  test('an invalid date is refused, then a real import leads to the score and alert steps', async ({
    page,
  }) => {
    await expect(page.getByRole('heading', { name: 'Import your portfolio' })).toBeVisible();
    await expect(page.getByRole('button', { name: /next: turn on alerts/i })).toHaveCount(0);

    // A missing/invalid renewal date must be rejected inline: the tool never
    // invents a date for the renewal clock.
    await page.getByLabel(/registrar csv export/i).fill('vintagecoffee.com,not-a-date');
    await expect(page.getByText(/renewal date/i).first()).toBeVisible();
    await expect(page.getByRole('button', { name: /analyze portfolio/i })).toBeDisabled();

    await page.getByLabel(/registrar csv export/i).fill('vintagecoffee.com,2027-04-10,18');
    await expect(page.getByRole('button', { name: /analyze portfolio/i })).toBeEnabled();
    await page.getByRole('button', { name: /analyze portfolio/i }).click();
    await page.getByRole('button', { name: /next: try a score/i }).click();
    await expect(page.getByRole('heading', { name: 'Score a domain' })).toBeVisible();

    await page.getByRole('button', { name: /use sample data instead/i }).click();
    await page.getByRole('button', { name: /next: turn on alerts/i }).click();
    await expect(page.getByRole('heading', { name: 'Turn on alerts' })).toBeVisible();
  });
});
