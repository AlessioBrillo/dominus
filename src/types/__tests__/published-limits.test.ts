// SPDX-License-Identifier: AGPL-3.0-only
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { TEAM_PLAN_LIMITS } from '../team.js';

// The SPA prints the limits as copy; this keeps the copy tied to what is enforced.
describe('published plan limits', () => {
  const page = (name: string): string =>
    readFileSync(new URL(`../../../frontend/src/pages/${name}`, import.meta.url), 'utf8');
  const { free, pro, team } = TEAM_PLAN_LIMITS;
  const n = (value: number): string => value.toLocaleString('en-US');

  it('matches the landing page', () => {
    const landing = page('LandingPage.tsx');
    for (const plan of [free, pro, team]) {
      expect(landing).toContain(`${n(plan.candidatesScored)} candidates scored per month`);
      expect(landing).toContain(`${n(plan.domainsTracked)} domains tracked`);
      expect(landing).toContain(`${n(plan.apiCalls)} API writes per month`);
    }
  });

  it('matches the billing page', () => {
    const billing = page('BillingPage.tsx');
    for (const plan of [pro, team]) {
      expect(billing).toContain(`${n(plan.candidatesScored)} candidates scored per month`);
      expect(billing).toContain(`${n(plan.domainsTracked)} domains tracked`);
      expect(billing).toContain(
        `${String(plan.seats)} people, ${String(plan.apiKeys)} machine keys, ${n(plan.apiCalls)} API writes per month`,
      );
    }
  });
});
