// SPDX-License-Identifier: AGPL-3.0-only
import { expect } from '@playwright/test';
import type { APIRequestContext, Page } from '@playwright/test';

export const E2E_API_KEY = 'sk-e2e-test-key';

// Authenticates through the real login form. The Layout swaps the LoginForm
// for the app shell once the key is verified; the placeholder input being
// detached is the signal that authentication succeeded.
export async function login(page: Page): Promise<void> {
  await page.goto('/');
  const input = page.getByPlaceholder('API Key');
  await input.waitFor({ state: 'visible' });
  await input.fill(E2E_API_KEY);
  await page.getByRole('button', { name: 'Authenticate' }).click();
  await page.getByPlaceholder('API Key').waitFor({ state: 'detached' });
}

const REVIEW_DOMAINS = ['review-a11y-one.com', 'review-a11y-two.com'];

/** The review with something in it: a selection, an open reason and a decided drop. */
export async function fillRenewalReview(page: Page, request: APIRequestContext): Promise<void> {
  const headers = { Authorization: `Bearer ${E2E_API_KEY}` };
  const renewalDate = new Date(Date.now() + 20 * 86_400_000).toISOString().slice(0, 10);
  const imported = await request.post('/api/v1/portfolio/import', {
    headers,
    data: {
      domains: REVIEW_DOMAINS.map((domain) => ({ domain, renewalDate, renewalCost: 12 })),
    },
  });
  expect(imported.ok()).toBe(true);
  const decided = await request.post('/api/v1/portfolio/decisions', {
    headers,
    data: { domains: [REVIEW_DOMAINS[1]], decision: 'drop', reason: 'e2e' },
  });
  expect(decided.ok()).toBe(true);
  await page.goto('/renewal-review');
  await expect(page.getByTestId('drop-confirmation')).toBeVisible();
  await page.getByRole('checkbox', { name: `Select ${REVIEW_DOMAINS[0]}` }).check();
  await expect(page.getByRole('button', { name: 'keep the selected domains' })).toBeVisible();
}

export async function clearRenewalReview(request: APIRequestContext): Promise<void> {
  for (const domain of REVIEW_DOMAINS) {
    await request.delete(`/api/v1/portfolio/${domain}`, {
      headers: { Authorization: `Bearer ${E2E_API_KEY}` },
    });
  }
}
