// SPDX-License-Identifier: AGPL-3.0-only
import { useMutation } from '@tanstack/react-query';
import { toast } from 'sonner';
import { api } from '@/api/client';
import { PlanLimitBanner } from '@/components/PlanLimitBanner';
import { Fragment, useCallback, useMemo, useState } from 'react';
import {
  useReactTable,
  getCoreRowModel,
  getSortedRowModel,
  getFilteredRowModel,
  getPaginationRowModel,
  createColumnHelper,
  flexRender,
  type SortingState,
  type ColumnFiltersState,
} from '@tanstack/react-table';
import { ArrowUpDown, MoreVertical, RefreshCw, RotateCcw, Trash2, Eye } from 'lucide-react';
import {
  usePortfolioList,
  useRescorePortfolio,
  useRefreshVerdicts,
  useUpdateVerdict,
  useRemoveFromPortfolio,
  useUpdatePortfolioEntry,
  useImportPortfolio,
} from '@/hooks/usePortfolio';
import {
  previewPortfolioImport,
  type ImportDateFormat,
  type ImportComparison,
  type PortfolioImportRow,
  type RegistrarImportKind,
  type UpdatePortfolioEntryInput,
} from '@/api/portfolio';
import { useRecordOutcome } from '@/hooks/useOutcomes';
import { isValidIsoCalendarDate } from '@/lib/portfolio-import';
import { Button } from '@/components/ui/button';
import { downloadCsv, portfolioToCsv } from '@/lib/export-csv';
import { money } from '@/lib/money';
import { CarryCostCard } from '@/components/CarryCostCard';
import { RenewalSavingsCard } from '@/components/RenewalSavingsCard';
import { Card, CardContent, CardHeader } from '@/components/ui/card';
import { Badge } from '@/components/ui/badge';
import { Input } from '@/components/ui/input';
import { Skeleton } from '@/components/ui/skeleton';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
} from '@/components/ui/alert-dialog';
import { verdictLabel, verdictVariant } from '@/lib/verdict';
import type { PortfolioEntry } from '@/types/domain';

type RowData = PortfolioEntry;

/** The decision of the person leads; the engine's opinion stays readable next to it. */
function PositionBadge({ entry }: { entry: PortfolioEntry }) {
  if (entry.closedAs) return <Badge variant="outline">{entry.closedAs}</Badge>;
  if (!entry.decision)
    return <Badge variant={verdictVariant(entry.verdict)}>{verdictLabel(entry.verdict)}</Badge>;
  return (
    <span className="inline-flex flex-col gap-0.5">
      <Badge variant={verdictVariant(entry.decision)}>{entry.decision}</Badge>
      <span className="text-[11px] text-text-muted">
        your decision
        {entry.decision !== entry.verdict && ` · engine: ${verdictLabel(entry.verdict)}`}
      </span>
    </span>
  );
}

function daysUntilRenewal(renewalDate: string): number {
  const now = new Date();
  const renewal = new Date(renewalDate);
  const startOfDay = (d: Date) => Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate());
  return Math.round((startOfDay(renewal) - startOfDay(now)) / 86400000);
}

/** Stored values may be YYYY-MM-DD or full ISO timestamps; show a date-input value. */
function toDateInputValue(value: string | undefined): string {
  if (!value) return '';
  if (isValidIsoCalendarDate(value)) return value;
  const parsed = new Date(value);
  return Number.isNaN(parsed.getTime()) ? '' : parsed.toISOString().slice(0, 10);
}

/**
 * The renewal clock is real data, not a derived guess. Both views show the
 * saved value and let the user correct it from their registrar's records.
 */
interface RenewalDraft {
  renewalDate?: string;
  renewalCost?: string;
}

function RenewalEditor({
  entry,
  draft = {},
  onChange,
}: {
  entry: PortfolioEntry;
  draft?: RenewalDraft;
  onChange: (domain: string, patch: RenewalDraft) => void;
}) {
  const updateEntry = useUpdatePortfolioEntry();
  // Drafts live in the page, not in this cell component: a table refetch can
  // recreate cells, and a recreated cell must not throw away what the user
  // has typed but not saved yet.
  const renewalDate = draft.renewalDate ?? toDateInputValue(entry.renewalDate);
  const renewalCost =
    draft.renewalCost ?? (entry.renewalCost != null ? String(entry.renewalCost) : '');
  const [dateError, setDateError] = useState<string | null>(null);
  const [costError, setCostError] = useState<string | null>(null);

  const isSaving = updateEntry.isPending;

  const saveDate = () => {
    if (!isValidIsoCalendarDate(renewalDate)) {
      setDateError('Use a real calendar date in YYYY-MM-DD format.');
      return;
    }
    setDateError(null);
    const input: UpdatePortfolioEntryInput = { renewalDate: renewalDate.trim() };
    updateEntry.mutate({ domain: entry.domain, input });
  };

  const saveCost = () => {
    const value = Number(renewalCost);
    if (renewalCost.trim() === '' || !Number.isFinite(value) || value < 0) {
      setCostError('Enter a non-negative renewal cost.');
      return;
    }
    setCostError(null);
    const input: UpdatePortfolioEntryInput = { renewalCost: value };
    updateEntry.mutate({ domain: entry.domain, input });
  };

  return (
    <div className="flex flex-wrap items-center gap-1.5">
      <input
        type="date"
        aria-label={`Renewal date for ${entry.domain}`}
        value={renewalDate}
        onChange={(event) => onChange(entry.domain, { renewalDate: event.target.value })}
        disabled={isSaving}
        className="rounded border border-border bg-bg-elevated px-1.5 py-1 text-xs text-text-primary focus:outline-none focus:ring-2 focus:ring-brand-500/50"
      />
      <Button
        variant="outline"
        size="sm"
        className="h-7 px-2 text-xs"
        aria-label={`Save date for ${entry.domain}`}
        onClick={saveDate}
        disabled={isSaving}
      >
        Save
      </Button>
      <input
        type="number"
        min={0}
        step="0.01"
        aria-label={`Renewal cost for ${entry.domain}`}
        value={renewalCost}
        onChange={(event) => onChange(entry.domain, { renewalCost: event.target.value })}
        disabled={isSaving}
        className="w-20 rounded border border-border bg-bg-elevated px-1.5 py-1 text-xs text-text-primary focus:outline-none focus:ring-2 focus:ring-brand-500/50"
      />
      <Button
        variant="outline"
        size="sm"
        className="h-7 px-2 text-xs"
        aria-label={`Save cost for ${entry.domain}`}
        onClick={saveCost}
        disabled={isSaving}
      >
        Save
      </Button>
      {(dateError || costError) && (
        <p role="alert" className="w-full text-xs text-danger">
          {dateError ?? costError}
        </p>
      )}
    </div>
  );
}

/** What a second import changes, before it is confirmed. */
function ComparisonSummary({ comparison }: { comparison: ImportComparison }) {
  const { added, changed, missing, archived } = comparison;
  const list = (names: string[]): string =>
    names.slice(0, 10).join(', ') +
    (names.length > 10 ? ` and ${String(names.length - 10)} more` : '');
  return (
    <div className="space-y-1 text-xs text-text-secondary" data-testid="import-comparison">
      <p>
        {added} new, {changed.length} to update.
      </p>
      {changed.slice(0, 10).map(({ domain, from, to }) => (
        <p key={domain} className="text-text-muted">
          {domain}: {from.renewalDate} at {money(from.renewalCost, from.renewalCurrency)} →{' '}
          {to.renewalDate} at {money(to.renewalCost, to.renewalCurrency)}
        </p>
      ))}
      {changed.length > 10 && <p>…and {changed.length - 10} more to update</p>}
      {missing.length > 0 && (
        <p className="text-warning">
          Not in this file: {list(missing)}. Nothing happens to them: if you no longer hold them,
          archive them from the portfolio.
        </p>
      )}
      {archived.length > 0 && <p>Archived, left as they are: {list(archived)}.</p>}
    </div>
  );
}

/**
 * Import on-ramps belong on the Portfolio page, not only inside onboarding.
 * The contract is the registrar's own data: domain, renewal date, cost.
 */
function ImportPanel({ onClose }: { onClose: () => void }) {
  const [registrar, setRegistrar] = useState<RegistrarImportKind>('canonical');
  const [defaultCost, setDefaultCost] = useState('10');
  const [dateFormat, setDateFormat] = useState<ImportDateFormat | ''>('');
  const [csv, setCsv] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [rows, setRows] = useState<PortfolioImportRow[] | null>(null);
  const [warnings, setWarnings] = useState<string[]>([]);
  const [comparison, setComparison] = useState<ImportComparison | undefined>();
  const importMutation = useImportPortfolio();

  const handlePreview = async () => {
    setError(null);
    setRows(null);
    setWarnings([]);
    const cost = Number(defaultCost);
    if (!Number.isFinite(cost) || cost < 0) {
      setError('Enter a valid annual renewal cost (a non-negative number).');
      return;
    }
    try {
      const result = await previewPortfolioImport({
        csv,
        registrar,
        defaultRenewalCost: cost,
        dateFormat: dateFormat === '' ? undefined : dateFormat,
      });
      if (!result.ok) {
        setError(result.error ?? 'The CSV could not be imported.');
        return;
      }
      setRows(result.rows);
      setWarnings(result.warnings);
      setComparison(result.comparison);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'The preview could not be loaded.');
    }
  };

  const handleConfirm = () => {
    if (rows === null) return;
    importMutation.mutate(rows, { onSuccess: onClose });
  };

  return (
    <Card>
      <CardHeader>
        <h3 className="text-sm font-semibold text-text-primary">Import domains</h3>
      </CardHeader>
      <CardContent className="space-y-3">
        <p className="text-xs text-text-muted">
          Paste a registrar export. Dates and domains come from your registrar; the renewal cost is
          the default you declare below, shown here before anything is saved. Import the same
          registrar again at any time to refresh dates and prices.
        </p>
        <div className="flex flex-wrap gap-3">
          <div className="flex flex-col gap-1 text-xs text-text-muted">
            Registrar
            <select
              aria-label="Registrar export format"
              value={registrar}
              onChange={(event) => setRegistrar(event.target.value as RegistrarImportKind)}
              className="rounded-md border border-border bg-bg-primary p-2 text-sm text-text-primary"
            >
              <option value="canonical">Detect automatically</option>
              <option value="godaddy">GoDaddy</option>
              <option value="namecheap">Namecheap</option>
              <option value="cloudflare">Cloudflare</option>
              <option value="dynadot">Dynadot</option>
              <option value="porkbun">Porkbun</option>
            </select>
          </div>
          <div className="flex flex-col gap-1 text-xs text-text-muted">
            Annual renewal cost (€)
            <Input
              aria-label="Default annual renewal cost"
              type="number"
              min="0"
              value={defaultCost}
              onChange={(event) => setDefaultCost(event.target.value)}
              className="w-32"
            />
          </div>
          <label className="flex flex-col gap-1 text-xs text-text-muted">
            Dates like 04/10/2027
            <select
              value={dateFormat}
              onChange={(event) => setDateFormat(event.target.value as ImportDateFormat | '')}
              className="rounded-md border border-border bg-bg-primary p-2 text-sm text-text-primary"
            >
              <option value="">Ask me if ambiguous</option>
              <option value="mdy">MM/DD/YYYY</option>
              <option value="dmy">DD/MM/YYYY</option>
            </select>
          </label>
        </div>
        <input
          type="file"
          accept=".csv,.txt,text/csv,text/plain"
          aria-label="Upload a registrar CSV file"
          onChange={(event) => {
            const file = event.target.files?.[0];
            if (file !== undefined && file.size <= 2_000_000) void file.text().then(setCsv);
          }}
          className="block w-full text-xs text-text-muted"
        />
        <textarea
          aria-label="Portfolio import CSV"
          rows={5}
          value={csv}
          onChange={(event) => setCsv(event.target.value)}
          placeholder={'Domain Name,Expires\nexample.com,2027-04-12'}
          className="w-full rounded-md border border-border bg-bg-primary p-2 text-sm text-text-primary"
        />
        <Button size="sm" variant="outline" onClick={handlePreview} disabled={csv.trim() === ''}>
          Preview import
        </Button>
        {error !== null && (
          <p role="alert" className="text-xs text-danger">
            {error}
          </p>
        )}
        {rows !== null && (
          <div data-testid="import-preview" className="space-y-2">
            <p className="text-xs font-semibold text-text-primary">
              {rows.length} domain(s) ready to import
            </p>
            <table className="w-full text-left text-xs text-text-primary">
              <thead>
                <tr>
                  <th>Domain</th>
                  <th>Renewal date</th>
                  <th>Cost</th>
                  <th>Registrar</th>
                </tr>
              </thead>
              <tbody>
                {rows.slice(0, 25).map((row) => (
                  <tr key={row.domain}>
                    <td>{row.domain}</td>
                    <td>{row.renewalDate}</td>
                    <td>{money(row.renewalCost, row.renewalCurrency)}</td>
                    <td>{row.registrar ?? 'manual'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
            {rows.length > 25 && (
              <p className="text-xs text-text-muted">...and {rows.length - 25} more</p>
            )}
            {comparison && <ComparisonSummary comparison={comparison} />}
            {warnings.map((warning) => (
              <p key={warning} className="text-xs text-warning">
                {warning}
              </p>
            ))}
          </div>
        )}
        <div className="flex gap-2">
          <Button
            size="sm"
            onClick={handleConfirm}
            disabled={rows === null || importMutation.isPending}
          >
            {importMutation.isPending ? 'Importing...' : 'Confirm import'}
          </Button>
          <Button size="sm" variant="outline" onClick={onClose}>
            Cancel
          </Button>
        </div>
      </CardContent>
    </Card>
  );
}

export function PortfolioPage() {
  const { data: portfolio = [], isLoading, error } = usePortfolioList();
  const [showArchive, setShowArchive] = useState(false);
  const archivedCount = portfolio.filter((entry) => entry.closedAt).length;
  const visible = useMemo(
    () => portfolio.filter((entry) => Boolean(entry.closedAt) === showArchive),
    [portfolio, showArchive],
  );
  const recordOutcome = useRecordOutcome();
  const { mutate: mutateOutcome } = recordOutcome;
  const moveDomain = useCallback(
    (domain: string, type: 'dropped' | 'renewed'): void =>
      mutateOutcome(
        { domain, type, occurredAt: new Date().toISOString() },
        {
          onSuccess: () =>
            toast.success(
              type === 'dropped'
                ? `${domain} archived: no more alerts, its history is kept`
                : `${domain} is active again`,
            ),
          onError: (err: Error) => toast.error(err.message),
        },
      ),
    [mutateOutcome],
  );
  // A secret feed URL: the calendar app keeps renewal dates current by itself.
  const calendarFeed = useMutation({
    mutationFn: () => api.post<{ url: string }>('/tenant/notifications/calendar-feed'),
    onSuccess: async ({ url }) => {
      await navigator.clipboard?.writeText(url).catch(() => undefined);
      toast.success('Calendar link copied', {
        description: `Add it in your calendar app as "subscribe from URL": ${url}. A new link revokes the previous one.`,
        duration: 15_000,
      });
    },
    onError: (err: Error) => toast.error(err.message),
  });
  const rescore = useRescorePortfolio();
  const verdicts = useRefreshVerdicts();
  const updateVerdict = useUpdateVerdict();
  const removeDomain = useRemoveFromPortfolio();
  const [sorting, setSorting] = useState<SortingState>([]);
  const [columnFilters, setColumnFilters] = useState<ColumnFiltersState>([]);
  const [globalFilter, setGlobalFilter] = useState('');
  const [showImport, setShowImport] = useState(false);
  const [expandedDomain, setExpandedDomain] = useState<string | null>(null);
  const [renewalDrafts, setRenewalDrafts] = useState<Record<string, RenewalDraft>>({});
  const setRenewalDraft = useCallback((domain: string, patch: RenewalDraft): void => {
    setRenewalDrafts((prev) => ({ ...prev, [domain]: { ...prev[domain], ...patch } }));
  }, []);
  const [reasonPrompt, setReasonPrompt] = useState<{
    domain: string;
    verdict: 'keep' | 'drop' | 'reprice';
    toolVerdict: string;
  } | null>(null);
  const [reason, setReason] = useState('');

  /**
   * Overruling the engine is allowed, but never silent. The reason becomes
   * the calibration signal for the design-partner cohort (ADR-0120).
   */
  const requestVerdict = (domain: string, verdict: 'keep' | 'drop' | 'reprice'): void => {
    const toolVerdict = portfolio.find((entry) => entry.domain === domain)?.verdict ?? 'unknown';
    if (toolVerdict !== verdict && toolVerdict !== 'unknown' && toolVerdict !== 'undecided') {
      setReasonPrompt({ domain, verdict, toolVerdict });
      setReason('');
      return;
    }
    updateVerdict.mutate({ domain, input: { verdict } });
  };

  const confirmReason = (): void => {
    if (reasonPrompt === null || reason.trim() === '') return;
    updateVerdict.mutate(
      {
        domain: reasonPrompt.domain,
        input: { verdict: reasonPrompt.verdict, notes: reason.trim() },
      },
      { onSuccess: () => setReasonPrompt(null) },
    );
  };

  const columns = useMemo(() => {
    const col = createColumnHelper<RowData>();
    return [
      col.accessor('domain', {
        header: 'Domain',
        cell: (info) => (
          <span className="font-mono text-sm font-medium text-text-primary">{info.getValue()}</span>
        ),
      }),
      col.accessor('acquisitionCost', {
        header: 'Cost',
        cell: (info) => (
          <span className="font-mono text-sm text-text-secondary">
            {info.getValue() != null
              ? money(info.getValue()!, info.row.original.renewalCurrency)
              : '—'}
          </span>
        ),
      }),
      col.accessor('renewalDate', {
        header: 'Renewal',
        cell: (info) => {
          const date = info.getValue();
          const days = date ? daysUntilRenewal(date) : null;
          const soon = days !== null && days <= 60;
          return (
            <div className="space-y-1">
              <span
                className={`block text-sm font-mono ${soon ? 'text-danger' : 'text-text-secondary'}`}
              >
                {date ? new Date(date).toLocaleDateString() : '—'}
                {soon && <span className="ml-1">⚠</span>}
              </span>
              <RenewalEditor
                entry={info.row.original}
                draft={renewalDrafts[info.row.original.domain]}
                onChange={setRenewalDraft}
              />
            </div>
          );
        },
      }),
      col.accessor('currentScore', {
        header: 'Score',
        cell: (info) => (
          <span className="font-mono text-sm text-text-primary">
            {info.getValue() != null ? `${info.getValue()!.toFixed(0)}` : '—'}
          </span>
        ),
      }),
      col.accessor('suggestedListPrice', {
        header: 'List Price',
        cell: (info) => (
          <span className="font-mono text-sm text-accent">
            {info.getValue() != null ? `€${info.getValue()!.toFixed(0)}` : '—'}
          </span>
        ),
      }),
      col.accessor('verdict', {
        header: 'Verdict',
        cell: (info) => {
          return (
            <div className="flex items-center gap-2">
              <PositionBadge entry={info.row.original} />
              {info.row.original.verdictReason && (
                <span
                  className="text-xs text-text-muted truncate max-w-32 cursor-help"
                  title={info.row.original.verdictReason}
                >
                  {info.row.original.verdictReason.length > 30
                    ? info.row.original.verdictReason.slice(0, 30) + '…'
                    : info.row.original.verdictReason}
                </span>
              )}
            </div>
          );
        },
      }),
      col.display({
        id: 'actions',
        header: '',
        cell: (info) => {
          const domain = info.row.original.domain;
          if (info.row.original.closedAt) {
            return (
              <Button size="sm" variant="outline" onClick={() => moveDomain(domain, 'renewed')}>
                Reactivate
              </Button>
            );
          }
          const isUpdating = updateVerdict.isPending && updateVerdict.variables?.domain === domain;
          return (
            <div className="flex items-center gap-1">
              <Button
                variant="ghost"
                size="sm"
                className="h-7 w-7 p-0"
                aria-label={`Toggle details for ${domain}`}
                aria-expanded={expandedDomain === domain}
                onClick={() => setExpandedDomain(expandedDomain === domain ? null : domain)}
              >
                <Eye className="h-3.5 w-3.5" aria-hidden="true" />
              </Button>
              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <Button
                    variant="ghost"
                    size="sm"
                    className="h-7 w-7 p-0"
                    disabled={isUpdating}
                    aria-label={`Verdict actions for ${domain}`}
                  >
                    <MoreVertical className="h-3.5 w-3.5" aria-hidden="true" />
                  </Button>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end" className="w-36">
                  <DropdownMenuItem onClick={() => requestVerdict(domain, 'keep')}>
                    Keep
                  </DropdownMenuItem>
                  <DropdownMenuItem onClick={() => requestVerdict(domain, 'reprice')}>
                    Reprice
                  </DropdownMenuItem>
                  <DropdownMenuItem onClick={() => requestVerdict(domain, 'drop')}>
                    Drop
                  </DropdownMenuItem>
                  <DropdownMenuSeparator />
                  <DropdownMenuItem onClick={() => moveDomain(domain, 'dropped')}>
                    Archive (not renewing)
                  </DropdownMenuItem>
                  <AlertDialog>
                    <AlertDialogTrigger asChild>
                      <DropdownMenuItem
                        className="text-danger"
                        onSelect={(e) => e.preventDefault()}
                      >
                        <Trash2 className="h-3.5 w-3.5 mr-2" />
                        Remove
                      </DropdownMenuItem>
                    </AlertDialogTrigger>
                    <AlertDialogContent>
                      <AlertDialogHeader>
                        <AlertDialogTitle>Remove from portfolio?</AlertDialogTitle>
                        <AlertDialogDescription>
                          This permanently deletes <strong>{domain}</strong> with its history: a
                          recorded renewal saving is lost too. To stop alerts and free the slot but
                          keep the history, use &quot;Archive (not renewing)&quot; instead.
                        </AlertDialogDescription>
                      </AlertDialogHeader>
                      <AlertDialogFooter>
                        <AlertDialogCancel>Cancel</AlertDialogCancel>
                        <AlertDialogAction
                          onClick={() => removeDomain.mutate(domain)}
                          className="bg-danger hover:bg-danger/90"
                        >
                          Remove
                        </AlertDialogAction>
                      </AlertDialogFooter>
                    </AlertDialogContent>
                  </AlertDialog>
                </DropdownMenuContent>
              </DropdownMenu>
            </div>
          );
        },
      }),
    ];
  }, [expandedDomain, updateVerdict, removeDomain, renewalDrafts, setRenewalDraft, moveDomain]);

  const table = useReactTable({
    data: visible,
    columns,
    state: { sorting, columnFilters, globalFilter },
    onSortingChange: setSorting,
    onColumnFiltersChange: setColumnFilters,
    onGlobalFilterChange: setGlobalFilter,
    getCoreRowModel: getCoreRowModel(),
    getSortedRowModel: getSortedRowModel(),
    getFilteredRowModel: getFilteredRowModel(),
    getPaginationRowModel: getPaginationRowModel(),
    initialState: { pagination: { pageSize: 25 } },
  });

  if (isLoading) {
    return (
      <div className="space-y-6">
        <h2 className="text-2xl font-bold text-text-primary">Portfolio</h2>
        <Card>
          <CardHeader>
            <Skeleton className="h-4 w-32" />
          </CardHeader>
          <CardContent className="space-y-3">
            {Array.from({ length: 5 }).map((_, i) => (
              <Skeleton key={i} className="h-10 w-full" />
            ))}
          </CardContent>
        </Card>
      </div>
    );
  }

  if (error) {
    return (
      <div className="space-y-6">
        <h2 className="text-2xl font-bold text-text-primary">Portfolio</h2>
        <Card>
          <CardContent className="flex flex-col items-center py-8">
            <p className="text-danger text-sm mb-4">
              {error instanceof Error ? error.message : 'Failed to load portfolio'}
            </p>
          </CardContent>
        </Card>
      </div>
    );
  }

  return (
    <div className="space-y-6">
      <PlanLimitBanner />
      <div className="flex items-center justify-between flex-wrap gap-3">
        <h2 className="text-2xl font-bold text-text-primary">Portfolio</h2>
        <div className="flex items-center gap-2">
          <Input
            aria-label="Search domains"
            placeholder="Search domains..."
            value={globalFilter}
            onChange={(e) => setGlobalFilter(e.target.value)}
            className="w-48 h-8 text-xs"
          />
          {(archivedCount > 0 || showArchive) && (
            <Button
              variant="outline"
              size="sm"
              aria-pressed={showArchive}
              onClick={() => setShowArchive((previous) => !previous)}
            >
              {showArchive ? 'Show active' : `Archive (${String(archivedCount)})`}
            </Button>
          )}
          <Button
            variant="outline"
            size="sm"
            onClick={() => setShowImport((previous) => !previous)}
          >
            Import domains
          </Button>
          <Button
            variant="outline"
            size="sm"
            onClick={() => downloadCsv('dominus-portfolio.csv', portfolioToCsv(portfolio))}
            disabled={portfolio.length === 0}
          >
            Export CSV
          </Button>
          <Button
            variant="outline"
            size="sm"
            onClick={() => calendarFeed.mutate()}
            disabled={portfolio.length === 0 || calendarFeed.isPending}
          >
            Subscribe in your calendar
          </Button>
          <Button
            variant="outline"
            size="sm"
            onClick={() => rescore.mutate()}
            disabled={rescore.isPending}
          >
            <RefreshCw className="h-3 w-3 mr-1" />
            {rescore.isPending ? 'Rescoring...' : 'Rescore'}
          </Button>
          <Button
            variant="outline"
            size="sm"
            onClick={() => verdicts.mutate()}
            disabled={verdicts.isPending}
          >
            <RotateCcw className="h-3 w-3 mr-1" />
            {verdicts.isPending ? 'Refreshing...' : 'Verdicts'}
          </Button>
        </div>
      </div>

      <div className="grid gap-4 md:grid-cols-2">
        <RenewalSavingsCard />
        <CarryCostCard />
      </div>

      {reasonPrompt !== null && (
        <Card data-testid="disagreement-reason">
          <CardHeader>
            <h3 className="text-sm font-semibold text-text-primary">
              Why did you overrule the {reasonPrompt.toolVerdict} verdict for {reasonPrompt.domain}?
            </h3>
          </CardHeader>
          <CardContent className="space-y-3">
            <p className="text-xs text-text-muted">
              The engine suggested <strong>{reasonPrompt.toolVerdict}</strong>; you chose{' '}
              <strong>{reasonPrompt.verdict}</strong>. Your reason is recorded with the decision and
              feeds the backtest.
            </p>
            <textarea
              aria-label="Reason for disagreeing with the verdict"
              rows={3}
              value={reason}
              onChange={(event) => setReason(event.target.value)}
              className="w-full rounded-md border border-border bg-bg-primary p-2 text-sm text-text-primary"
            />
            {reason.trim() === '' && (
              <p role="alert" className="text-xs text-danger">
                A reason is required before an overruled decision is saved.
              </p>
            )}
            <div className="flex gap-2">
              <Button size="sm" onClick={confirmReason} disabled={reason.trim() === ''}>
                Save decision
              </Button>
              <Button size="sm" variant="outline" onClick={() => setReasonPrompt(null)}>
                Cancel
              </Button>
            </div>
          </CardContent>
        </Card>
      )}

      {showImport && <ImportPanel onClose={() => setShowImport(false)} />}

      {portfolio.length === 0 ? (
        <Card>
          <CardContent className="py-12 text-center text-sm text-text-muted">
            No domains in portfolio. Import your registrar's renewal list above to start the
            keep/drop decision.
          </CardContent>
        </Card>
      ) : (
        <>
          {/* Decision-first cards for phones; the sortable table stays on desktop. */}
          <div className="space-y-3 lg:hidden" data-testid="portfolio-cards">
            {table.getRowModel().rows.map((row) => {
              const entry = row.original;
              const days = entry.renewalDate ? daysUntilRenewal(entry.renewalDate) : null;
              return (
                <Card key={entry.domain}>
                  <CardContent className="py-4 space-y-3">
                    <div className="flex items-start justify-between gap-3">
                      <div className="min-w-0">
                        <p className="text-sm font-semibold text-text-primary break-all">
                          {entry.domain}
                        </p>
                        <p className="mt-1 text-xs text-text-muted">
                          Score {entry.currentScore != null ? entry.currentScore.toFixed(0) : '—'} ·
                          List (estimate){' '}
                          {entry.suggestedListPrice != null
                            ? `€${entry.suggestedListPrice.toFixed(0)}`
                            : '—'}
                        </p>
                      </div>
                      <PositionBadge entry={entry} />
                    </div>
                    {days != null && !entry.closedAt && (
                      <p className={days <= 60 ? 'text-xs text-danger' : 'text-xs text-text-muted'}>
                        {days <= 0
                          ? `Renewal overdue by ${Math.abs(days)} days`
                          : `Renews in ${days} days`}
                      </p>
                    )}
                    <div className="space-y-1">
                      <p className="text-xs text-text-muted">
                        Renewal date &amp; annual cost (from your registrar)
                      </p>
                      <RenewalEditor
                        entry={entry}
                        draft={renewalDrafts[entry.domain]}
                        onChange={setRenewalDraft}
                      />
                    </div>
                    {entry.verdictReason && (
                      <p className="text-xs text-text-muted">{entry.verdictReason}</p>
                    )}
                    <p className="text-[11px] text-text-muted" role="note">
                      Estimates, not appraisals. Verify before you spend.
                    </p>
                    {entry.closedAt ? (
                      <Button
                        size="sm"
                        variant="outline"
                        onClick={() => moveDomain(entry.domain, 'renewed')}
                      >
                        Reactivate
                      </Button>
                    ) : (
                      <div className="grid grid-cols-3 gap-2">
                        {(['keep', 'reprice', 'drop'] as const).map((verdict) => (
                          <Button
                            key={verdict}
                            size="sm"
                            variant="outline"
                            disabled={updateVerdict.isPending}
                            onClick={() => requestVerdict(entry.domain, verdict)}
                          >
                            {verdict.charAt(0).toUpperCase() + verdict.slice(1)}
                          </Button>
                        ))}
                      </div>
                    )}
                  </CardContent>
                </Card>
              );
            })}
          </div>

          <div className="hidden lg:block rounded-xl border border-border overflow-hidden">
            <table className="w-full" data-testid="portfolio-table">
              <thead>
                {table.getHeaderGroups().map((hg) => (
                  <tr key={hg.id} className="bg-bg-muted">
                    {hg.headers.map((header) => (
                      <th
                        key={header.id}
                        className="text-left py-3 px-4 text-xs font-medium text-text-muted uppercase tracking-wider cursor-pointer select-none hover:text-text-primary"
                        onClick={header.column.getToggleSortingHandler()}
                      >
                        <div className="flex items-center gap-1">
                          {flexRender(header.column.columnDef.header, header.getContext())}
                          <ArrowUpDown className="h-3 w-3" />
                        </div>
                      </th>
                    ))}
                  </tr>
                ))}
              </thead>
              <tbody className="bg-bg-elevated">
                {table.getRowModel().rows.map((row) => (
                  <Fragment key={row.id}>
                    <tr
                      key={row.id}
                      className="border-b border-border hover:bg-bg-hover transition-colors"
                    >
                      {row.getVisibleCells().map((cell) => (
                        <td key={cell.id} className="py-3 px-4">
                          {flexRender(cell.column.columnDef.cell, cell.getContext())}
                        </td>
                      ))}
                    </tr>
                    {expandedDomain === row.original.domain && (
                      <tr key={`${row.id}-detail`}>
                        <td
                          colSpan={columns.length}
                          className="bg-bg-muted/50 px-4 py-3 border-b border-border"
                        >
                          <div className="grid grid-cols-3 gap-4 text-sm">
                            <div>
                              <span className="text-text-muted text-xs uppercase tracking-wider block mb-1">
                                Details
                              </span>
                              <p className="text-text-secondary">TLD: {row.original.tld}</p>
                              <p className="text-text-secondary">
                                Registrar: {row.original.registrar}
                              </p>
                              <p className="text-text-secondary">
                                Acquired: {new Date(row.original.acquiredAt).toLocaleDateString()}
                              </p>
                              <p className="text-text-secondary">
                                Renewal cost:{' '}
                                {row.original.renewalCost != null
                                  ? money(row.original.renewalCost, row.original.renewalCurrency)
                                  : '—'}
                                /yr
                              </p>
                            </div>
                            {row.original.verdictReason && (
                              <div className="col-span-2">
                                <span className="text-text-muted text-xs uppercase tracking-wider block mb-1">
                                  Verdict Reason
                                </span>
                                <p className="text-text-secondary whitespace-pre-wrap">
                                  {row.original.verdictReason}
                                </p>
                              </div>
                            )}
                            {row.original.decisionReason && (
                              <div className="col-span-2">
                                <span className="text-text-muted text-xs uppercase tracking-wider block mb-1">
                                  Your reason
                                </span>
                                <p className="text-text-secondary whitespace-pre-wrap">
                                  {row.original.decisionReason}
                                </p>
                              </div>
                            )}
                            {row.original.notes && (
                              <div className="col-span-2">
                                <span className="text-text-muted text-xs uppercase tracking-wider block mb-1">
                                  Notes
                                </span>
                                <p className="text-text-secondary whitespace-pre-wrap">
                                  {row.original.notes}
                                </p>
                              </div>
                            )}
                          </div>
                        </td>
                      </tr>
                    )}
                  </Fragment>
                ))}
              </tbody>
            </table>
          </div>

          <div className="flex items-center justify-between text-sm text-text-muted">
            <span>
              Showing {table.getRowModel().rows.length} of {visible.length} domains
            </span>
            <div className="flex items-center gap-2">
              <Button
                variant="outline"
                size="sm"
                onClick={() => table.previousPage()}
                disabled={!table.getCanPreviousPage()}
              >
                Previous
              </Button>
              <span className="text-xs">
                Page {table.getState().pagination.pageIndex + 1} of {table.getPageCount()}
              </span>
              <Button
                variant="outline"
                size="sm"
                onClick={() => table.nextPage()}
                disabled={!table.getCanNextPage()}
              >
                Next
              </Button>
            </div>
          </div>
        </>
      )}
    </div>
  );
}
