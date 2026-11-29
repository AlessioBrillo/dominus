// SPDX-License-Identifier: AGPL-3.0-only
export const queryKeys = {
  me: {
    current: () => ['me'] as const,
  },
  apiKeys: {
    all: ['api-keys'] as const,
    list: () => [...queryKeys.apiKeys.all, 'list'] as const,
  },
  dashboard: {
    all: ['dashboard'] as const,
    stats: () => [...queryKeys.dashboard.all, 'stats'] as const,
  },
  candidates: {
    all: ['candidates'] as const,
    list: (runId?: string) => [...queryKeys.candidates.all, 'list', runId] as const,
  },
  portfolio: {
    all: ['portfolio'] as const,
    list: () => [...queryKeys.portfolio.all, 'list'] as const,
    renewalSavings: () => [...queryKeys.portfolio.all, 'renewal-savings'] as const,
  },
  analytics: {
    all: ['analytics'] as const,
    pnl: () => [...queryKeys.analytics.all, 'pnl'] as const,
    accuracy: () => [...queryKeys.analytics.all, 'accuracy'] as const,
  },
  bids: {
    all: ['bids'] as const,
    list: () => [...queryKeys.bids.all, 'list'] as const,
  },
  outcomes: {
    all: ['outcomes'] as const,
    list: () => [...queryKeys.outcomes.all, 'list'] as const,
  },
  settings: {
    all: ['settings'] as const,
    health: () => [...queryKeys.settings.all, 'health'] as const,
    providers: () => [...queryKeys.settings.all, 'providers'] as const,
  },
  automation: {
    all: ['automation'] as const,
    settings: () => [...queryKeys.automation.all, 'settings'] as const,
    steps: (status?: string) => [...queryKeys.automation.all, 'steps', status] as const,
    audit: () => [...queryKeys.automation.all, 'audit'] as const,
  },
  runs: {
    all: ['runs'] as const,
    list: () => [...queryKeys.runs.all, 'list'] as const,
    detail: (id?: string) => [...queryKeys.runs.all, 'detail', id] as const,
  },
  watchlist: {
    all: ['watchlist'] as const,
    list: () => [...queryKeys.watchlist.all, 'list'] as const,
  },
  backtest: {
    all: ['backtest'] as const,
    report: () => [...queryKeys.backtest.all, 'report'] as const,
  },
  scheduler: {
    all: ['scheduler'] as const,
    list: () => [...queryKeys.scheduler.all, 'list'] as const,
  },
  billing: {
    all: ['billing'] as const,
    subscription: () => [...queryKeys.billing.all, 'subscription'] as const,
  },
  team: {
    all: ['team'] as const,
    summary: () => [...queryKeys.team.all, 'summary'] as const,
  },
  usage: {
    all: ['usage'] as const,
    history: () => [...queryKeys.usage.all, 'history'] as const,
  },
  sustainability: {
    all: ['sustainability'] as const,
  },
  tenantCredentials: {
    all: ['tenant-credentials'] as const,
  },
  admin: {
    all: ['admin'] as const,
    overview: () => [...queryKeys.admin.all, 'overview'] as const,
    tenants: () => [...queryKeys.admin.all, 'tenants'] as const,
    tenantUsage: (tenantId: string, days: number) =>
      [...queryKeys.admin.all, 'tenant-usage', tenantId, days] as const,
  },
};
