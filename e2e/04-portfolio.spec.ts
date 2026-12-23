// SPDX-License-Identifier: AGPL-3.0-only
import { test, expect } from '@playwright/test';
import { login } from './utils';

test.describe('portfolio', () => {
  test('shows the seeded portfolio entries', async ({ page }) => {
    await login(page);
    await page.goto('/portfolio');

    await expect(page.getByRole('heading', { name: 'Portfolio' })).toBeVisible();
    // Scoped to the portfolio table: the page also renders the carry-cost
    // table (ADR-0083 M5), whose rows carry the same domain names. A
    // page-wide `tr` filter matches both tables and trips Playwright's
    // strict-mode violation — the drift that kept this spec red.
    const portfolio = page.getByTestId('portfolio-table');
    const keepRow = portfolio.locator('tr').filter({ hasText: 'keep-domain.com' });
    await expect(keepRow).toBeVisible();
    await expect(keepRow.getByText('keep', { exact: true })).toBeVisible();
    await expect(portfolio.locator('tr').filter({ hasText: 'drop-domain.net' })).toBeVisible();
  });

  test('changing a verdict via the row menu persists across reloads', async ({ page }) => {
    await login(page);
    await page.goto('/portfolio');

    const portfolio = page.getByTestId('portfolio-table');
    const row = portfolio.locator('tr').filter({ hasText: 'keep-domain.com' });
    await expect(row.getByText('keep', { exact: true })).toBeVisible();

    // The renewal cell now has inline Save buttons, so target the row menu by
    // its accessible name instead of by position.
    await row.getByRole('button', { name: /Verdict actions for keep-domain\.com/i }).click();
    await page.getByRole('menuitem', { name: 'Drop' }).click();

    // Overruling the engine verdict now requires a recorded reason.
    const prompt = page.getByTestId('disagreement-reason');
    await expect(prompt).toBeVisible();
    await prompt
      .getByLabel('Reason for disagreeing with the verdict')
      .fill('Renewal cost doubled this year');
    await prompt.getByRole('button', { name: 'Save decision' }).click();

    await expect(row.getByText('drop', { exact: true })).toBeVisible({ timeout: 5_000 });

    await page.reload();
    const rowAfterReload = portfolio.locator('tr').filter({ hasText: 'keep-domain.com' });
    await expect(rowAfterReload.getByText('drop', { exact: true })).toBeVisible();
  });

  test('the renewal date and cost can be corrected inline and persist', async ({ page }) => {
    await login(page);
    await page.goto('/portfolio');

    const portfolio = page.getByTestId('portfolio-table');
    const row = portfolio.locator('tr').filter({ hasText: 'keep-domain.com' });
    const dateInput = row.getByLabel(/Renewal date for keep-domain\.com/i);
    const costInput = row.getByLabel(/Renewal cost for keep-domain\.com/i);

    // Values come from the saved entry; the page never invents them. Do not
    // assert the seed's exact date: a retry of this test may already have
    // persisted an earlier edit into the shared E2E database.
    await expect(dateInput).toHaveValue(/^\d{4}-\d{2}-\d{2}$/);
    await expect(costInput).toHaveValue(/^\d+(\.\d+)?$/);

    await dateInput.fill('2029-05-20');
    const dateSaved = page.waitForResponse(
      (response) =>
        response.request().method() === 'PATCH' && response.url().includes('/portfolio/'),
    );
    await row.getByRole('button', { name: /Save date for keep-domain\.com/i }).click();
    await dateSaved;
    await expect(dateInput).toHaveValue('2029-05-20');

    await costInput.fill('14.5');
    const costSaved = page.waitForResponse(
      (response) =>
        response.request().method() === 'PATCH' && response.url().includes('/portfolio/'),
    );
    await row.getByRole('button', { name: /Save cost for keep-domain\.com/i }).click();
    await costSaved;
    await expect(costInput).toHaveValue('14.5');

    await page.reload();
    const rowAfterReload = portfolio.locator('tr').filter({ hasText: 'keep-domain.com' });
    await expect(rowAfterReload.getByLabel(/Renewal date for keep-domain\.com/i)).toHaveValue(
      '2029-05-20',
    );
    await expect(rowAfterReload.getByLabel(/Renewal cost for keep-domain\.com/i)).toHaveValue(
      '14.5',
    );
  });

  test('an archived domain leaves the active list and can be reactivated', async ({ page }) => {
    await login(page);
    await page.goto('/portfolio');

    const portfolio = page.getByTestId('portfolio-table');
    const row = portfolio.locator('tr').filter({ hasText: 'keep-domain.com' });
    await row.getByRole('button', { name: /Verdict actions for keep-domain\.com/i }).click();
    await page.getByRole('menuitem', { name: 'Archive (not renewing)' }).click();
    await expect(row).toHaveCount(0);

    await page.reload();
    await page.getByRole('button', { name: /^Archive \(\d+\)$/ }).click();
    await expect(row.getByText('dropped', { exact: true })).toBeVisible();
    await row.getByRole('button', { name: 'Reactivate' }).click();
    await expect(row).toHaveCount(0);

    await page.getByRole('button', { name: 'Show active' }).click();
    await expect(row).toBeVisible();
  });
});
