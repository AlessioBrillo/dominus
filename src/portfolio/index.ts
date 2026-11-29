// SPDX-License-Identifier: AGPL-3.0-only
export { PortfolioManager } from './portfolio-manager.js';
export type { PortfolioSummary } from './portfolio-manager.js';
export { computeRenewalClock, isRenewalImminent } from './renewal-clock.js';
export { computeDropVerdict, DEFAULT_DROP_VERDICT_CONFIG } from './drop-verdict-engine.js';
export { DropExecutor, DEFAULT_DROP_EXECUTOR_CONFIG } from './drop-executor.js';
export type { DropExecutionResult } from './drop-executor.js';
export type { DropVerdictResult, DropVerdictConfig, DropMethod } from './drop-verdict-engine.js';
export { computeNpv } from './npv-calculator.js';
export type { NpvInput, NpvResult } from './npv-calculator.js';
export { RenewalAlertEngine } from './renewal-alert-engine.js';
export type { AlertEngineResult } from './renewal-alert-engine.js';
export { PortfolioReportService } from './portfolio-report-service.js';
export { PnlService } from './pnl-service.js';
export type { PnlSummary, PnlPerDomain, PnlMonthlyTrend, PnlReport } from './pnl-service.js';
export { ExpiryWatcher, ExpiryWindow } from './expiry-watcher.js';
export type {
  DomainExpiryInfo,
  ExpiryWatcherConfig,
  ExpiryWatcherPollResult,
  DomainExpiryCallback,
} from './expiry-watcher.js';
