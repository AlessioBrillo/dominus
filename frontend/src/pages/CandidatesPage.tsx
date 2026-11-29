// SPDX-License-Identifier: AGPL-3.0-only
import { useEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useMutation } from '@tanstack/react-query';
import { toast } from 'sonner';
import { Play } from 'lucide-react';
import { passCandidate } from '@/api/candidates';
import { useCandidatesList, useRunsList, useRunPipeline } from '@/hooks/useCandidates';
import type { RunPipelineRequest } from '@/api/candidates';
import { CandidateCard } from '@/components/CandidateCard';
import { Button } from '@/components/ui/button';
import { Card, CardContent } from '@/components/ui/card';
import { Badge } from '@/components/ui/badge';
import { Skeleton } from '@/components/ui/skeleton';
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs';

export function CandidatesPage() {
  const navigate = useNavigate();
  const [selectedRunId, setSelectedRunId] = useState<string | undefined>();
  const { data: candidates = [], isLoading, error } = useCandidatesList(selectedRunId);
  const { data: runs = [] } = useRunsList();
  const runPipeline = useRunPipeline();
  const autoSelectedRun = useRef(false);
  // A pass is recorded server-side but the card is removed only in this
  // session: the server keeps the candidate for history and backtests.
  const [passedDomains, setPassedDomains] = useState<string[]>([]);
  const [passingDomain, setPassingDomain] = useState<string | null>(null);
  const [keywordsInput, setKeywordsInput] = useState('');
  const [closeoutInput, setCloseoutInput] = useState('');
  const [inputError, setInputError] = useState<string | null>(null);

  const passMutation = useMutation({
    mutationFn: (domain: string) => passCandidate(domain),
    onMutate: (domain) => setPassingDomain(domain),
    onSuccess: (_result, domain) => {
      setPassedDomains((previous) =>
        previous.includes(domain) ? previous : [...previous, domain],
      );
      toast.success(`Passed on ${domain}`);
    },
    onError: (error: Error, domain) => {
      toast.error(error.message || `Could not pass on ${domain}`);
    },
    onSettled: () => setPassingDomain(null),
  });

  // A domain is submitted at most once: the card is hidden on success and the
  // button is disabled while its request is in flight (idempotent UI).
  const handlePass = (domain: string) => {
    if (passingDomain !== null || passedDomains.includes(domain)) return;
    passMutation.mutate(domain);
  };

  // The candidates API requires a runId; default to the most recent run on
  // first load so the page does not error out before the user picks a tab.
  useEffect(() => {
    if (!autoSelectedRun.current && runs.length > 0) {
      const firstRunId = runs[0]?.runId;
      if (firstRunId) {
        autoSelectedRun.current = true;
        setSelectedRunId(firstRunId);
      }
    }
  }, [runs]);

  // The web product must be able to generate candidates: the old button
  // posted {} and the pipeline produced nothing (First Receipts).
  const buildRunRequest = (): RunPipelineRequest | null => {
    const keywords = keywordsInput
      .split(/[\n,]+/u)
      .map((term) => term.trim())
      .filter((term) => term !== '');

    const closeoutEntries = closeoutInput
      .split(/\r?\n/u)
      .map((line) => line.trim())
      .filter((line) => line !== '' && !line.toLowerCase().startsWith('domain'))
      .map((line) => {
        const [domain = '', age = '', backlinks = '', snapshots = ''] = line
          .split(',')
          .map((cell) => cell.trim());
        const numberOrUndefined = (value: string): number | undefined => {
          if (value === '') return undefined;
          const parsed = Number(value);
          return Number.isFinite(parsed) ? parsed : undefined;
        };
        return {
          domain,
          ...(numberOrUndefined(age) !== undefined ? { domainAge: numberOrUndefined(age) } : {}),
          ...(numberOrUndefined(backlinks) !== undefined
            ? { backlinks: numberOrUndefined(backlinks) }
            : {}),
          ...(numberOrUndefined(snapshots) !== undefined
            ? { waybackSnapshots: numberOrUndefined(snapshots) }
            : {}),
        };
      })
      .filter((entry) => entry.domain !== '');

    if (keywords.length === 0 && closeoutEntries.length === 0) {
      setInputError(
        'Enter at least one keyword or one closeout row (domain,age,backlinks,wayback).',
      );
      return null;
    }
    setInputError(null);
    return {
      ...(keywords.length > 0 ? { keywords } : {}),
      ...(closeoutEntries.length > 0 ? { closeoutEntries } : {}),
    };
  };

  const handleRun = (): void => {
    const request = buildRunRequest();
    if (request === null) return;
    runPipeline.mutate(request);
  };

  const visible = candidates.filter((c) => !passedDomains.includes(c.domain));
  const recommended = visible.filter((c) => c.status === 'recommended');
  const scored = visible.filter((c) => c.status !== 'recommended');

  return (
    <div className="space-y-6">
      <div className="flex items-center justify-between">
        <h2 className="text-2xl font-bold text-text-primary">Candidates</h2>
        <Button onClick={handleRun} disabled={runPipeline.isPending}>
          <Play className="h-4 w-4 mr-2" />
          {runPipeline.isPending ? 'Running...' : 'Run Pipeline'}
        </Button>
      </div>

      <Card>
        <CardContent className="p-4 space-y-3">
          <p className="text-xs text-text-muted">
            Candidates are generated from what you enter here. A run with no input produces no
            candidates.
          </p>
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
            <label className="flex flex-col gap-1 text-xs text-text-secondary">
              Keywords or brandable names (one per line)
              <textarea
                aria-label="Candidate keywords"
                rows={4}
                value={keywordsInput}
                onChange={(event) => setKeywordsInput(event.target.value)}
                placeholder={'vintage coffee\nai workflow'}
                className="rounded-md border border-border bg-bg-primary p-2 text-sm text-text-primary"
              />
            </label>
            <label className="flex flex-col gap-1 text-xs text-text-secondary">
              Closeout CSV — domain,age,backlinks,wayback
              <textarea
                aria-label="Closeout CSV"
                rows={4}
                value={closeoutInput}
                onChange={(event) => setCloseoutInput(event.target.value)}
                placeholder={'vintagecoffee.com,12,45,120'}
                className="rounded-md border border-border bg-bg-primary p-2 text-sm text-text-primary"
              />
            </label>
          </div>
          {inputError !== null && <p className="text-xs text-danger">{inputError}</p>}
          {runPipeline.isError && (
            <p className="text-xs text-danger">
              {runPipeline.error instanceof Error
                ? runPipeline.error.message
                : 'The pipeline run failed'}
            </p>
          )}
        </CardContent>
      </Card>

      {error && (
        <Card>
          <CardContent className="flex flex-col items-center py-8">
            <p className="text-danger text-sm">
              {error instanceof Error ? error.message : 'Failed to load candidates'}
            </p>
          </CardContent>
        </Card>
      )}

      {runs.length > 0 && (
        <Tabs
          value={selectedRunId ?? 'all'}
          onValueChange={(v) => setSelectedRunId(v === 'all' ? undefined : v)}
        >
          <TabsList>
            {/* A run filter, not a tab set: there is no tab panel to control. */}
            <TabsTrigger value="all" aria-controls={undefined}>
              All Runs
            </TabsTrigger>
            {runs.slice(0, 5).map((run) => (
              <TabsTrigger key={run.runId} value={run.runId} aria-controls={undefined}>
                {run.runId.slice(0, 8)}
              </TabsTrigger>
            ))}
          </TabsList>
        </Tabs>
      )}

      {isLoading ? (
        <div className="grid grid-cols-1 lg:grid-cols-2 xl:grid-cols-3 gap-4">
          {Array.from({ length: 6 }).map((_, i) => (
            <Card key={i}>
              <CardContent className="p-4 space-y-3">
                <Skeleton className="h-5 w-32" />
                <Skeleton className="h-3 w-16" />
                <div className="grid grid-cols-2 gap-2">
                  <Skeleton className="h-12" />
                  <Skeleton className="h-12" />
                </div>
              </CardContent>
            </Card>
          ))}
        </div>
      ) : candidates.length === 0 ? (
        <Card>
          <CardContent className="flex flex-col items-center py-12">
            <p className="text-text-muted text-sm mb-1">No candidates found</p>
            <p className="text-text-muted text-xs">Run a pipeline to generate candidates</p>
          </CardContent>
        </Card>
      ) : (
        <>
          {recommended.length > 0 && (
            <div>
              <h3 className="text-sm font-semibold text-success mb-3 uppercase tracking-wider flex items-center gap-2">
                Recommended
                <Badge variant="success">{recommended.length}</Badge>
              </h3>
              <div className="grid grid-cols-1 lg:grid-cols-2 xl:grid-cols-3 gap-4">
                {recommended.map((c) => (
                  <CandidateCard
                    key={c.domain}
                    candidate={c}
                    onBuy={(domain) => navigate(`/buy?domain=${encodeURIComponent(domain)}`)}
                    onDismiss={handlePass}
                    dismissDisabled={passingDomain === c.domain}
                  />
                ))}
              </div>
            </div>
          )}
          {scored.length > 0 && (
            <div className="mt-6">
              <h3 className="text-sm font-semibold text-warning mb-3 uppercase tracking-wider flex items-center gap-2">
                Scored
                <Badge variant="warning">{scored.length}</Badge>
              </h3>
              <div className="grid grid-cols-1 lg:grid-cols-2 xl:grid-cols-3 gap-4">
                {scored.map((c) => (
                  <CandidateCard
                    key={c.domain}
                    candidate={c}
                    onDismiss={handlePass}
                    dismissDisabled={passingDomain === c.domain}
                  />
                ))}
              </div>
            </div>
          )}
        </>
      )}
    </div>
  );
}
