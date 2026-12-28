// SPDX-License-Identifier: AGPL-3.0-only
import type { PortfolioRepository } from '../db/repositories/portfolio-repository.js';
import type { OutcomeRepository } from '../db/repositories/outcome-repository.js';
import type {
  PortfolioReport,
  DomainRoi,
  RoiReport,
  TldBreakdown,
  VerdictBreakdown,
  DomainRiskItem,
} from '../types/portfolio-report.js';
import { computeRenewalClock } from './renewal-clock.js';
import { computeNpv } from './npv-calculator.js';
import type { FxRateProvider } from '../providers/fx/ecb-fx-rate-provider.js';
import { loadRenewalToEur, type RenewalToEur } from './renewal-cost.js';
import type { PortfolioEntry } from '../types/portfolio.js';

export class PortfolioReportService {
  constructor(
    private readonly portfolioRepo: PortfolioRepository,
    private readonly outcomeRepo: OutcomeRepository,
    private readonly dropScoreThreshold: number = 25,
    private readonly renewalWarningDays: number = 30,
    private readonly fx?: FxRateProvider,
  ) {}

  async generate(): Promise<PortfolioReport> {
    const all = await this.portfolioRepo.findAll();
    // Archived domains cost nothing more: they count in the realised result
    // (what was paid and earned), not in the burn, the verdicts or the risk.
    const entries = all.filter((e) => e.closedAt === undefined);
    const totalDomains = entries.length;

    if (all.length === 0) {
      return {
        generatedAt: new Date().toISOString(),
        totalDomains: 0,
        totalAcquisitionCost: 0,
        totalAnnualRenewalCost: 0,
        unconvertedRenewals: 0,
        monthlyBurnRate: 0,
        domainsWithScore: 0,
        domainsWithListPrice: 0,
        averageScore: 0,
        totalExpectedValue: 0,
        totalSuggestedListPrice: 0,
        totalRealisedRevenue: 0,
        totalRenewalCostPaid: 0,
        netProfit: 0,
        roiPct: 0,
        aggregateNpv: 0,
        aggregateProjectedAnnualReturn: 0,
        breakdownByVerdict: [],
        breakdownByTld: [],
        domainsAtRisk: [],
      };
    }

    const totalAcquisitionCost = all.reduce((s, e) => s + e.acquisitionCost, 0);
    const toEur = await loadRenewalToEur(all, this.fx);
    const renewalEur = (e: PortfolioEntry): number => toEur(e)?.eur ?? 0;
    const totalAnnualRenewalCost = entries.reduce((s, e) => s + renewalEur(e), 0);
    const unconvertedRenewals = entries.filter((e) => toEur(e) === undefined).length;
    const scored = entries.filter((e) => e.currentScore !== undefined);
    const withListPrice = entries.filter((e) => e.suggestedListPrice !== undefined);
    const averageScore =
      scored.length > 0 ? scored.reduce((s, e) => s + (e.currentScore ?? 0), 0) / scored.length : 0;

    // ADR-0119: money only from evidence. A list price is persisted only when
    // the score had a comparable-sales range, so a domain without one adds
    // nothing here — there is no constant to stand in for it.
    const totalSuggestedListPrice = withListPrice.reduce(
      (s, e) => s + (e.suggestedListPrice ?? 0),
      0,
    );
    const totalExpectedValue = totalSuggestedListPrice;

    // Aggregate NPV only across domains whose value is evidence-backed.
    let aggregateNpv = 0;
    let aggregateProjectedAnnualReturn = 0;
    for (const e of scored) {
      const renewal = toEur(e);
      if (e.suggestedListPrice === undefined || renewal === undefined) continue;
      const normalisedScore = Math.min(1, Math.max(0, (e.currentScore ?? 0) / 100));
      const npvResult = computeNpv(
        {
          expectedValue: e.suggestedListPrice,
          confidence: normalisedScore,
          acquisitionCost: e.acquisitionCost,
          renewalCost: renewal.eur,
        },
        0.05,
        5,
      );
      aggregateNpv += npvResult.npv;
      aggregateProjectedAnnualReturn += npvResult.projectedAnnualReturn;
    }

    const soldOutcomes = await this.outcomeRepo.findByType('sold');
    const totalRealisedRevenue = soldOutcomes.reduce((s, o) => s + (o.salePriceEur ?? 0), 0);

    const totalOutcomes = await this.outcomeRepo.findAll();
    const totalRenewalCostPaid = all.reduce((s, e) => {
      const renewals = totalOutcomes.filter(
        (o) => o.domain === e.domain && o.type === 'renewed',
      ).length;
      return s + renewals * renewalEur(e);
    }, 0);

    const netProfit = totalRealisedRevenue - totalAcquisitionCost - totalRenewalCostPaid;
    const totalCost = totalAcquisitionCost + totalRenewalCostPaid;
    const roiPct = totalCost > 0 ? (netProfit / totalCost) * 100 : 0;

    const verdictMap = new Map<string, { count: number; totalValue: number; totalCost: number }>();
    for (const e of entries) {
      const v = e.verdict;
      const current = verdictMap.get(v) ?? { count: 0, totalValue: 0, totalCost: 0 };
      current.count++;
      current.totalValue += e.suggestedListPrice ?? 0;
      current.totalCost += e.acquisitionCost;
      verdictMap.set(v, current);
    }
    const breakdownByVerdict: VerdictBreakdown[] = Array.from(verdictMap.entries()).map(
      ([verdict, data]) => ({
        verdict,
        count: data.count,
        totalExpectedValue: data.totalValue,
        totalAcquisitionCost: data.totalCost,
      }),
    );

    const tldMap = new Map<string, { count: number; acq: number; renew: number; value: number }>();
    for (const e of entries) {
      const current = tldMap.get(e.tld) ?? { count: 0, acq: 0, renew: 0, value: 0 };
      current.count++;
      current.acq += e.acquisitionCost;
      current.renew += renewalEur(e);
      current.value += e.suggestedListPrice ?? 0;
      tldMap.set(e.tld, current);
    }
    const breakdownByTld: TldBreakdown[] = Array.from(tldMap.entries())
      .map(([tld, data]) => ({
        tld,
        count: data.count,
        totalAcquisitionCost: data.acq,
        totalAnnualRenewalCost: data.renew,
        totalExpectedValue: data.value,
      }))
      .sort((a, b) => b.count - a.count);

    const domainsAtRisk: DomainRiskItem[] = entries
      .map((e) => {
        const clock = computeRenewalClock(e);
        return {
          domain: e.domain,
          daysUntilRenewal: clock.daysUntilRenewal,
          currentScore: e.currentScore,
          suggestedListPrice: e.suggestedListPrice,
          acquisitionCost: e.acquisitionCost,
          renewalCost: e.renewalCost,
          renewalCurrency: e.renewalCurrency ?? 'EUR',
          verdict: e.verdict,
        };
      })
      .filter(
        (r) =>
          r.daysUntilRenewal <= this.renewalWarningDays ||
          (r.currentScore !== undefined && r.currentScore < this.dropScoreThreshold),
      )
      .sort((a, b) => a.daysUntilRenewal - b.daysUntilRenewal);

    return {
      generatedAt: new Date().toISOString(),
      totalDomains,
      totalAcquisitionCost,
      totalAnnualRenewalCost,
      unconvertedRenewals,
      monthlyBurnRate: +(totalAnnualRenewalCost / 12).toFixed(2),
      domainsWithScore: scored.length,
      domainsWithListPrice: withListPrice.length,
      averageScore: +averageScore.toFixed(2),
      totalExpectedValue: +totalExpectedValue.toFixed(2),
      totalSuggestedListPrice: +totalSuggestedListPrice.toFixed(2),
      totalRealisedRevenue: +totalRealisedRevenue.toFixed(2),
      totalRenewalCostPaid: +totalRenewalCostPaid.toFixed(2),
      netProfit: +netProfit.toFixed(2),
      roiPct: +roiPct.toFixed(2),
      aggregateNpv: +aggregateNpv.toFixed(2),
      aggregateProjectedAnnualReturn: +aggregateProjectedAnnualReturn.toFixed(2),
      breakdownByVerdict,
      breakdownByTld,
      domainsAtRisk,
    };
  }

  async domainRoi(domain: string): Promise<DomainRoi | null> {
    const entry = await this.portfolioRepo.findByDomain(domain);
    if (!entry) return null;
    return this.#roiOf(entry, await loadRenewalToEur([entry], this.fx));
  }

  async #roiOf(entry: PortfolioEntry, toEur: RenewalToEur): Promise<DomainRoi> {
    const domain = entry.domain;
    const renewal = toEur(entry);

    const outcomes = await this.outcomeRepo.findByDomain(domain);
    const soldOutcome = outcomes.find((o) => o.type === 'sold');
    const dropOutcome = outcomes.find((o) => o.type === 'dropped');
    const expiredOutcome = outcomes.find((o) => o.type === 'expired');
    const renewalCount = outcomes.filter((o) => o.type === 'renewed').length;

    const totalRenewalCostPaid = renewalCount * (renewal?.eur ?? 0);
    const totalCost = entry.acquisitionCost + totalRenewalCostPaid;

    const daysHeld = entry.acquiredAt
      ? Math.max(1, Math.floor((Date.now() - new Date(entry.acquiredAt).getTime()) / 86_400_000))
      : 1;

    if (soldOutcome) {
      const salePrice = soldOutcome.salePriceEur ?? 0;
      return {
        domain,
        acquisitionCost: entry.acquisitionCost,
        totalRenewalCostPaid,
        totalCost,
        salePriceEur: salePrice,
        grossProfit: salePrice - entry.acquisitionCost,
        netProfit: salePrice - totalCost,
        roiPct: totalCost > 0 ? +(((salePrice - totalCost) / totalCost) * 100).toFixed(2) : 0,
        status: 'sold',
        daysHeld: Math.max(
          1,
          Math.floor(
            (new Date(soldOutcome.occurredAt).getTime() - new Date(entry.acquiredAt).getTime()) /
              86_400_000,
          ),
        ),
      };
    }

    if (dropOutcome || expiredOutcome) {
      return {
        domain,
        acquisitionCost: entry.acquisitionCost,
        totalRenewalCostPaid,
        totalCost,
        salePriceEur: undefined,
        grossProfit: -entry.acquisitionCost,
        netProfit: -totalCost,
        roiPct: -100,
        status: dropOutcome ? 'dropped' : 'expired',
        daysHeld,
      };
    }

    return {
      domain,
      acquisitionCost: entry.acquisitionCost,
      totalRenewalCostPaid,
      totalCost,
      salePriceEur: undefined,
      grossProfit: -entry.acquisitionCost,
      netProfit: -totalCost,
      roiPct: -100,
      status: 'holding',
      daysHeld,
    };
  }

  async allRoi(): Promise<RoiReport> {
    const entries = await this.portfolioRepo.findAll();
    const domainDetails: DomainRoi[] = [];
    const toEur = await loadRenewalToEur(entries, this.fx);

    for (const entry of entries) {
      const roi = await this.#roiOf(entry, toEur);
      const renewal = toEur(entry);
      {
        // Compute NPV for holding domains
        if (
          roi.status === 'holding' &&
          entry.currentScore !== undefined &&
          entry.suggestedListPrice !== undefined &&
          renewal !== undefined
        ) {
          const normalisedScore = Math.min(1, Math.max(0, entry.currentScore / 100));
          const npvResult = computeNpv(
            {
              expectedValue: entry.suggestedListPrice,
              confidence: normalisedScore,
              acquisitionCost: entry.acquisitionCost,
              renewalCost: renewal.eur,
            },
            0.05,
            5,
          );
          roi.npv = npvResult.npv;
          roi.projectedAnnualReturn = npvResult.projectedAnnualReturn;
        }
        domainDetails.push(roi);
      }
    }

    const soldDomains = domainDetails.filter((d) => d.status === 'sold');
    const holdingDomains = domainDetails.filter((d) => d.status === 'holding');
    const droppedDomains = domainDetails.filter(
      (d) => d.status === 'dropped' || d.status === 'expired',
    );

    const totalAcquisitionCost = domainDetails.reduce((s, d) => s + d.acquisitionCost, 0);
    const totalRenewalCostPaid = domainDetails.reduce((s, d) => s + d.totalRenewalCostPaid, 0);
    const totalCost = totalAcquisitionCost + totalRenewalCostPaid;
    const totalRevenue = soldDomains.reduce((s, d) => s + (d.salePriceEur ?? 0), 0);
    const netProfit = totalRevenue - totalCost;
    const roiPct = totalCost > 0 ? +((netProfit / totalCost) * 100).toFixed(2) : 0;

    const aggregateNpv = domainDetails.reduce((s, d) => s + (d.npv ?? 0), 0);

    return {
      generatedAt: new Date().toISOString(),
      totalDomains: entries.length,
      soldDomains: soldDomains.length,
      holdingDomains: holdingDomains.length,
      droppedDomains: droppedDomains.length,
      totalAcquisitionCost,
      totalRenewalCostPaid,
      totalCost,
      totalRevenue,
      netProfit,
      roiPct,
      aggregateNpv: +aggregateNpv.toFixed(2),
      domainDetails: domainDetails.sort((a, b) => a.roiPct - b.roiPct),
    };
  }
}
