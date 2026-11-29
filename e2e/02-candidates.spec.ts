// SPDX-License-Identifier: AGPL-3.0-only
import { test, expect } from '@playwright/test';
import { login } from './utils';

test.describe('candidates', () => {
  test('lists candidates from the most recent run', async ({ page }) => {
    await login(page);
    await page.goto('/candidates');

    await expect(page.getByRole('heading', { name: 'Candidates' })).toBeVisible();
    await expect(page.getByRole('heading', { name: 'candidate-one.com' })).toBeVisible();
    await expect(page.getByRole('heading', { name: 'candidate-two.io' })).toBeVisible();
    await expect(page.getByText(/Recommended/)).toBeVisible();
    await expect(page.getByText(/Scored/)).toBeVisible();
  });

  test('buying a recommended candidate opens the purchase page', async ({ page }) => {
    await login(page);
    await page.goto('/candidates');

    await page.getByRole('button', { name: /Buy/ }).click();
    await expect(page.getByRole('heading', { name: 'Purchase' })).toBeVisible();

    await page.getByRole('button', { name: 'Proceed' }).click();
    await expect(page).toHaveURL(/\/buy\?domain=candidate-one\.com/);
    await expect(page.getByRole('heading', { name: 'Purchase' })).toBeVisible();
  });

  test('passing a candidate records the decision through the pass endpoint', async ({ page }) => {
    await login(page);
    await page.goto('/candidates');

    const passButton = page.getByRole('button', { name: 'Pass on candidate-two.io' });
    await expect(passButton).toBeVisible();

    const passRequest = page.waitForRequest(
      (request) =>
        request.method() === 'POST' &&
        request.url().endsWith('/api/v1/candidates/candidate-two.io/pass'),
    );
    const passResponse = page.waitForResponse(
      (response) =>
        response.request().method() === 'POST' &&
        response.url().endsWith('/api/v1/candidates/candidate-two.io/pass'),
    );

    await passButton.click();
    expect((await passRequest).url()).toContain('/api/v1/candidates/candidate-two.io/pass');
    const response = await passResponse;
    expect(response.status()).toBe(200);
    expect(await response.json()).toMatchObject({ ok: true });

    // The pass is recorded server-side; only this session hides the card.
    await expect(page.getByRole('heading', { name: 'candidate-two.io' })).toHaveCount(0);
  });
});
