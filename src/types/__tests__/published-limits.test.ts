// SPDX-License-Identifier: AGPL-3.0-only
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { TEAM_PLAN_LIMITS } from '../team.js';

// The SPA prints the limits as copy; this keeps the copy tied to what is enforced.
describe('published plan limits', () => {
  const page = (name: string): string =>
    readFileSync(new URL(`../../../frontend/src/pages/${name}`, import.meta.url), 'utf8');
  const { free, pro } = TEAM_PLAN_LIMITS;

  it('matches the landing page', () => {
    const landing = page('LandingPage.tsx');
    for (const plan of [free, pro]) {
      expect(landing).toContain(`${String(plan.candidatesScored)} candidates scored per month`);
      expect(landing).toContain(`${String(plan.domainsTracked)} domains tracked`);
      expect(landing).toContain(`${plan.apiCalls.toLocaleString('en-US')} API writes per month`);
    }
  });

  it('matches the billing page', () => {
    const billing = page('BillingPage.tsx');
    expect(billing).toContain(`${String(pro.candidatesScored)} candidates scored per month`);
    expect(billing).toContain(`${String(pro.domainsTracked)} domains tracked`);
  });
});
