// SPDX-License-Identifier: AGPL-3.0-only
import { api } from './client.js';
import { fetchPortfolioEntries } from './portfolio.js';
import type { Alert, HealthResponse, PortfolioEntry } from '../types/domain.js';

export interface DashboardStats {
  totalDomains: number;
  keepCount: number;
  dropCount: number;
  repriceCount: number;
  undecidedCount: number;
  /** Domains whose renewal falls within the next 60 days (or is overdue). */
  renewalsDueCount: number;
  activeAlertCount: number;
  recentAlerts: Alert[];
  health: HealthResponse | null;
}

export interface DashboardResult {
  stats: DashboardStats;
  partialFailure: boolean;
  failureReasons: string[];
}

export async function fetchDashboardStats(signal?: AbortSignal): Promise<DashboardResult> {
  const failures: string[] = [];

  const [health, portfolioEntries, alertsData] = await Promise.allSettled([
    api.get<HealthResponse>('/health', signal),
    fetchPortfolioEntries(signal),
    api.get<{ alerts: Alert[] }>('/alerts', signal),
  ]);

  const healthVal =
    health.status === 'fulfilled'
      ? health.value
      : (() => {
          failures.push('health');
          return null;
        })();
  const portfolioVal =
    portfolioEntries.status === 'fulfilled'
      ? portfolioEntries.value
      : (() => {
          failures.push('portfolio');
          return [] as PortfolioEntry[];
        })();
  const alertsVal =
    alertsData.status === 'fulfilled'
      ? alertsData.value
      : (() => {
          failures.push('alerts');
          return { alerts: [] as Alert[] };
        })();

  const portfolio = portfolioVal.filter((p) => !p.closedAt);
  const position = (p: PortfolioEntry): string => p.decision ?? p.verdict;
  const alerts = alertsVal.alerts;

  return {
    stats: {
      totalDomains: portfolio.length,
      keepCount: portfolio.filter((p) => position(p) === 'keep').length,
      dropCount: portfolio.filter((p) => position(p) === 'drop').length,
      repriceCount: portfolio.filter((p) => ['reprice', 'hold'].includes(position(p))).length,
      undecidedCount: portfolio.filter((p) => position(p) === 'undecided').length,
      renewalsDueCount: portfolio.filter((p) => {
        const due = Date.parse(p.renewalDate);
        return Number.isFinite(due) && due - Date.now() <= 60 * 86_400_000;
      }).length,
      activeAlertCount: alerts.filter((a) => !a.acknowledgedAt).length,
      recentAlerts: alerts.filter((a) => !a.acknowledgedAt).slice(0, 5),
      health: healthVal,
    },
    partialFailure: failures.length > 0,
    failureReasons: failures,
  };
}
