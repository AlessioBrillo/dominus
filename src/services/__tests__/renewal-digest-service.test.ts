// SPDX-License-Identifier: AGPL-3.0-only
import { describe, it, expect, vi } from 'vitest';
import { RenewalDigestService } from '../renewal-digest-service.js';
import type { PortfolioManager } from '../../portfolio/portfolio-manager.js';
import type { Mailer } from '../../providers/email/mailer.js';

interface Entry {
  domain: string;
  renewalDate: string;
  verdict: string;
  renewalCost: number;
  tld: string;
  acquiredAt: string;
  acquisitionCost: number;
  registrar: string;
  verdictReason: string | null;
  verdictUpdatedAt: string | null;
}

function entry(
  domain: string,
  renewalDate: string,
  verdict: string,
): { entry: Entry; renewalClock: Record<string, never> } {
  return {
    entry: {
      domain,
      renewalDate,
      verdict,
      renewalCost: 12,
      tld: '.com',
      acquiredAt: '2025-01-01T00:00:00.000Z',
      acquisitionCost: 0,
      registrar: 'manual',
      verdictReason: null,
      verdictUpdatedAt: null,
    },
    renewalClock: {},
  };
}

const soon = new Date(Date.now() + 10 * 86_400_000).toISOString().slice(0, 10);

describe('RenewalDigestService', () => {
  it('emails the domains renewing soon and the realised saving only', async () => {
    const send = vi.fn();
    const configured = new RenewalDigestService({
      portfolioManager: {
        listMonitored: vi
          .fn()
          .mockResolvedValue([
            entry('alpha.com', soon, 'drop'),
            entry('old.com', '2020-01-01', 'keep'),
          ]),
      } as unknown as PortfolioManager,
      savings: {
        getRealised: vi.fn().mockResolvedValue({ realisedAvoidedRenewalEur: 18, count: 1 }),
      },
      mailer: { configured: true, send } as unknown as Mailer,
      recipient: vi.fn().mockResolvedValue({ to: 'owner@example.com' }),
    });

    const result = await configured.sendForTenant('tenant-a');

    expect(result.sent).toBe(true);
    expect(result.renewingSoon).toBe(1);
    expect(send).toHaveBeenCalledWith(expect.objectContaining({ to: 'owner@example.com' }));
    const message = send.mock.calls[0]?.[0] as { text: string };
    expect(message.text).toContain('alpha.com');
    expect(message.text).toMatch(/did you renew them\?\n- old\.com/);
    expect(message.text).toContain('€18.00');
    expect(message.text).not.toContain('projected saving');
  });

  it('asks only about undecided domains and lists the drops to carry out apart', async () => {
    const send = vi.fn();
    const decided = (domain: string, decision: string): unknown => {
      const item = entry(domain, soon, 'keep');
      return { ...item, entry: { ...item.entry, decision } };
    };
    const service = new RenewalDigestService({
      portfolioManager: {
        listMonitored: vi
          .fn()
          .mockResolvedValue([
            entry('open.com', soon, 'keep'),
            decided('kept.com', 'keep'),
            decided('leaving.com', 'drop'),
          ]),
      } as unknown as PortfolioManager,
      savings: {
        getRealised: vi.fn().mockResolvedValue({ realisedAvoidedRenewalEur: 0, count: 0 }),
      },
      mailer: { configured: true, send } as unknown as Mailer,
      recipient: vi.fn().mockResolvedValue({ to: 'owner@example.com' }),
    });

    await service.sendForTenant('t1');
    const { text } = send.mock.calls[0]?.[0] as { text: string };
    expect(text).toMatch(/needing a decision:\n- open\.com/);
    expect(text).toMatch(/then confirm:\n- leaving\.com/);
    expect(text).not.toContain('kept.com');
  });

  it('does not send when no mailer is configured but still reports the counts', async () => {
    const digest = new RenewalDigestService({
      portfolioManager: {
        listMonitored: vi.fn().mockResolvedValue([entry('alpha.com', soon, 'drop')]),
      } as unknown as PortfolioManager,
      savings: {
        getRealised: vi.fn().mockResolvedValue({ realisedAvoidedRenewalEur: 18, count: 1 }),
      },
      mailer: undefined,
      recipient: vi.fn().mockResolvedValue({ to: 'owner@example.com' }),
    });

    const result = await digest.sendForTenant('tenant-a');

    expect(result.sent).toBe(false);
    expect(result.renewingSoon).toBe(1);
    expect(result.realisedAvoidedRenewalEur).toBe(18);
  });

  it('records digest_sent only for a delivered digest', async () => {
    const record = vi.fn();
    const service = new RenewalDigestService({
      portfolioManager: {
        listMonitored: vi.fn().mockResolvedValue([entry('alpha.com', soon, 'keep')]),
      } as unknown as PortfolioManager,
      savings: {
        getRealised: vi.fn().mockResolvedValue({ realisedAvoidedRenewalEur: 0, count: 0 }),
      },
      mailer: { configured: true, send: vi.fn() } as unknown as Mailer,
      recipient: vi.fn().mockResolvedValue({ to: 'owner@example.com' }),
      events: { record },
    });

    await service.sendForTenant('t1');

    expect(record).toHaveBeenCalledWith({ tenantId: 't1', type: 'digest_sent' });
  });

  it('sends nothing to an empty workspace', async () => {
    const send = vi.fn();
    const service = new RenewalDigestService({
      portfolioManager: {
        listMonitored: vi.fn().mockResolvedValue([]),
      } as unknown as PortfolioManager,
      savings: {
        getRealised: vi.fn().mockResolvedValue({ realisedAvoidedRenewalEur: 0, count: 0 }),
      },
      mailer: { configured: true, send } as unknown as Mailer,
      recipient: vi.fn().mockResolvedValue({ to: 'owner@example.com' }),
    });

    expect((await service.sendForTenant('t1')).sent).toBe(false);
    expect(send).not.toHaveBeenCalled();
  });

  it('sends nothing when the tenant turned the digest off', async () => {
    const send = vi.fn();
    const service = new RenewalDigestService({
      portfolioManager: {
        listMonitored: vi.fn().mockResolvedValue([entry('alpha.com', soon, 'keep')]),
      } as unknown as PortfolioManager,
      savings: {
        getRealised: vi.fn().mockResolvedValue({ realisedAvoidedRenewalEur: 0, count: 0 }),
      },
      mailer: { configured: true, send } as unknown as Mailer,
      recipient: vi.fn().mockResolvedValue(undefined),
    });

    await service.sendForTenant('t1');
    expect(send).not.toHaveBeenCalled();
  });

  it('carries the one-click unsubscribe link, its headers and a link back to the app', async () => {
    const send = vi.fn();
    const service = new RenewalDigestService({
      portfolioManager: {
        listMonitored: vi.fn().mockResolvedValue([entry('alpha.com', soon, 'keep')]),
      } as unknown as PortfolioManager,
      savings: {
        getRealised: vi.fn().mockResolvedValue({ realisedAvoidedRenewalEur: 0, count: 0 }),
      },
      mailer: { configured: true, send } as unknown as Mailer,
      appUrl: 'https://app.example.com/',
      recipient: vi.fn().mockResolvedValue({
        to: 'owner@example.com',
        unsubscribeUrl: 'https://app.example.com/public/unsubscribe?t=x&kind=digest',
        headers: {
          'List-Unsubscribe': '<https://app.example.com/public/unsubscribe?t=x&kind=digest>',
        },
      }),
    });

    await service.sendForTenant('t1');
    const message = send.mock.calls[0]?.[0] as { text: string; headers: Record<string, string> };
    expect(message.text).toContain('https://app.example.com/renewal-review');
    expect(message.text).toContain('Stop this digest: https://app.example.com/public/unsubscribe');
    expect(message.headers['List-Unsubscribe']).toContain('unsubscribe');
  });
});
