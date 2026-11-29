// SPDX-License-Identifier: AGPL-3.0-only
import { useState } from 'react';
import { Search, AlertTriangle, Share2 } from 'lucide-react';
import { scoreDomain } from '@/api/score';
import { ScoreGauge } from '@/components/ScoreGauge';
import { PageHeader } from '@/components/PageHeader';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Skeleton } from '@/components/ui/skeleton';
import { Badge } from '@/components/ui/badge';
import type { ScoreResponse } from '@/api/score';

export function ScorePage() {
  const [domainInput, setDomainInput] = useState('');
  const [scoring, setScoring] = useState(false);
  const [result, setResult] = useState<ScoreResponse | null>(null);
  const [error, setError] = useState<string | null>(null);

  const handleScore = async () => {
    const domain = domainInput.trim();
    if (!domain) return;
    setScoring(true);
    setError(null);
    setResult(null);
    try {
      const res = await scoreDomain(domain);
      setResult(res);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to score domain');
    } finally {
      setScoring(false);
    }
  };

  return (
    <div className="space-y-6">
      <PageHeader title="Score a Domain" subtitle="Ad-hoc domain valuation with trademark check" />

      <Card>
        <CardHeader>
          <CardTitle>Domain Lookup</CardTitle>
        </CardHeader>
        <CardContent>
          <div className="flex gap-3">
            <Input
              placeholder="example.com"
              value={domainInput}
              onChange={(e) => setDomainInput(e.target.value)}
              onKeyDown={(e) => e.key === 'Enter' && handleScore()}
              className="flex-1"
            />
            <Button onClick={handleScore} disabled={scoring || !domainInput.trim()}>
              <Search className="h-4 w-4 mr-1" />
              {scoring ? 'Scoring...' : 'Score'}
            </Button>
          </div>
        </CardContent>
      </Card>

      {scoring && (
        <Card>
          <CardContent className="py-8">
            <div className="flex flex-col items-center gap-4">
              <Skeleton className="h-32 w-32 rounded-full" />
              <Skeleton className="h-4 w-48" />
              <Skeleton className="h-3 w-32" />
            </div>
          </CardContent>
        </Card>
      )}

      {error && (
        <Card>
          <CardContent className="py-6">
            <div className="flex items-center gap-3 text-danger">
              <AlertTriangle className="h-5 w-5" />
              <p className="text-sm">{error}</p>
            </div>
          </CardContent>
        </Card>
      )}

      {result && !scoring && (
        <>
          <div className="grid grid-cols-1 lg:grid-cols-3 gap-4">
            <Card className="lg:col-span-1">
              <CardContent className="py-6 space-y-4">
                <ScoreGauge label="Confidence" value={result.score.confidence} max={1} />
                <ScoreGauge label="Weighted Score" value={result.score.weightedScore} max={1} />
              </CardContent>
            </Card>
            <div className="lg:col-span-2 grid grid-cols-2 gap-4">
              <Card>
                <CardHeader>
                  <CardTitle>Expected Value (estimate)</CardTitle>
                </CardHeader>
                <CardContent>
                  <div className="text-2xl font-bold font-mono text-accent">
                    €{result.score.expectedValue.toFixed(0)}
                  </div>
                </CardContent>
              </Card>
              <Card>
                <CardHeader>
                  <CardTitle>Recommendation</CardTitle>
                </CardHeader>
                <CardContent>
                  <Badge
                    variant={result.score.recommended ? 'success' : 'outline'}
                    className="text-sm px-3 py-1"
                  >
                    {result.score.recommended ? 'BUY' : 'PASS'}
                  </Badge>
                </CardContent>
              </Card>
              <Card>
                <CardHeader>
                  <CardTitle>Suggested Buy Max</CardTitle>
                </CardHeader>
                <CardContent>
                  <div className="text-2xl font-bold font-mono text-brand-400">
                    €{result.score.suggestedBuyMax.toFixed(0)}
                  </div>
                </CardContent>
              </Card>
              <Card>
                <CardHeader>
                  <CardTitle>Suggested List Price</CardTitle>
                </CardHeader>
                <CardContent>
                  <div className="text-2xl font-bold font-mono text-success">
                    €{result.score.suggestedListPrice.toFixed(0)}
                  </div>
                </CardContent>
              </Card>
            </div>
          </div>

          <Card data-testid="evidence-card">
            <CardHeader className="flex flex-row items-center justify-between gap-2">
              <CardTitle>Evidence for this estimate</CardTitle>
              {typeof navigator !== 'undefined' && 'share' in navigator && (
                <Button
                  variant="outline"
                  size="sm"
                  onClick={() => {
                    void navigator
                      .share({
                        title: `DOMINUS — ${result.domain}`,
                        text: `Buy max €${result.score.suggestedBuyMax.toFixed(0)} · trademark ${result.trademark?.verdict ?? 'unverified'}. Estimate, not an appraisal.`,
                        url: `${window.location.origin}/public/domain/${encodeURIComponent(result.domain)}`,
                      })
                      .catch(() => undefined);
                  }}
                >
                  <Share2 className="h-3.5 w-3.5 mr-1" /> Share
                </Button>
              )}
            </CardHeader>
            <CardContent className="space-y-2">
              <p className="text-sm text-text-muted" role="note">
                Estimate, not an appraisal or investment advice. Verify before you spend.
              </p>
              <ul className="flex flex-wrap gap-2">
                {(result.score.signalStatus ?? []).map((signal) => (
                  <li
                    key={signal.name}
                    className={`rounded-full border px-3 py-1 text-xs ${
                      signal.available
                        ? 'border-success/40 text-success'
                        : 'border-border text-text-muted'
                    }`}
                  >
                    {signal.name}:{' '}
                    {signal.quality === 'synthetic'
                      ? 'synthetic demo data'
                      : signal.quality === 'estimated'
                        ? 'estimated'
                        : signal.quality === 'unavailable'
                          ? 'not available'
                          : signal.available
                            ? 'available'
                            : 'not available'}
                  </li>
                ))}
              </ul>
              {(result.score.signalStatus ?? []).some(
                (signal) => signal.source === 'namebio-retailstats',
              ) && (
                <p className="text-xs text-text-muted" role="note">
                  Commercial demand from retail sales:{' '}
                  <a
                    href="https://namebio.com"
                    target="_blank"
                    rel="noreferrer"
                    className="underline"
                  >
                    NameBio RetailStats
                  </a>
                  . Sale counts are not search volume.
                </p>
              )}
            </CardContent>
          </Card>

          <Card>
            <CardHeader>
              <CardTitle>Signal Breakdown</CardTitle>
            </CardHeader>
            <CardContent>
              <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
                {Object.entries(result.score.breakdown).map(([key, val]) => (
                  <div key={key} className="bg-bg-muted rounded-lg p-3">
                    <span className="text-xs text-text-muted uppercase block mb-1">{key}</span>
                    <span className="text-lg font-bold font-mono text-text-primary">
                      {(val.score * 100).toFixed(0)}
                    </span>
                    <span className="text-xs text-text-muted ml-1">
                      (w: {(val.weight * 100).toFixed(0)}%)
                    </span>
                  </div>
                ))}
              </div>
            </CardContent>
          </Card>

          {result.trademark && (
            <Card>
              <CardHeader>
                <CardTitle>Trademark Check</CardTitle>
              </CardHeader>
              <CardContent>
                <div className="flex items-center gap-3">
                  <Badge
                    variant={
                      result.trademark.verdict === 'clear'
                        ? 'success'
                        : result.trademark.verdict === 'blocked'
                          ? 'danger'
                          : 'warning'
                    }
                  >
                    {result.trademark.verdict}
                  </Badge>
                  <span className="text-sm text-text-secondary">
                    Verified sources: {result.trademark.verifiedSources.join(', ') || 'none'}
                  </span>
                  {result.trademark.partial && (
                    <span className="text-xs text-warning">(partial — one source unavailable)</span>
                  )}
                </div>
                {result.trademark.matchedMark && (
                  <p className="text-sm text-danger mt-2">
                    Match found: {result.trademark.matchedMark}
                  </p>
                )}
              </CardContent>
            </Card>
          )}
        </>
      )}
    </div>
  );
}
