// SPDX-License-Identifier: AGPL-3.0-only
import { useState } from 'react';
import { ShoppingCart, X } from 'lucide-react';
import { ScoreGauge } from './ScoreGauge';
import { ShareButton } from './ShareButton';
import { Card, CardContent, CardHeader } from '@/components/ui/card';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog';
import { euro, summarizeDecision } from '@/lib/decision-evidence';
import type { Candidate } from '@/types/domain';

interface CandidateCardProps {
  candidate: Candidate;
  onBuy?: (domain: string) => void;
  onDismiss?: (domain: string) => void;
  dismissDisabled?: boolean;
}

export function CandidateCard({
  candidate,
  onBuy,
  onDismiss,
  dismissDisabled = false,
}: CandidateCardProps) {
  const [showBuyDialog, setShowBuyDialog] = useState(false);
  const score = candidate.scoreResult;
  // The range is always shown; monetary figures exist only when comparable
  // sales back them up, and the buy figure only when the trademark gate
  // cleared (ADR-0115, ADR-0120).
  const decision =
    score !== null && score !== undefined
      ? summarizeDecision(score, candidate.status === 'recommended')
      : undefined;

  const statusVariant =
    candidate.status === 'recommended'
      ? 'success'
      : candidate.status === 'scored' || candidate.status === 'trademark_pending'
        ? 'warning'
        : 'default';

  return (
    <>
      <Card className="hover:border-border-strong transition-colors">
        <CardHeader>
          <div className="flex items-start justify-between">
            <div>
              <h3 className="text-lg font-semibold text-text-primary font-mono">
                {candidate.domain}
              </h3>
              <Badge variant={statusVariant} className="mt-1">
                {candidate.status}
              </Badge>
            </div>
            {onDismiss && (
              <button
                type="button"
                aria-label={`Pass on ${candidate.domain}`}
                title={`Pass on ${candidate.domain}`}
                disabled={dismissDisabled}
                onClick={() => onDismiss(candidate.domain)}
                className="text-text-muted hover:text-danger transition-colors disabled:opacity-50 disabled:cursor-not-allowed"
              >
                <X className="h-4 w-4" />
              </button>
            )}
          </div>
        </CardHeader>
        <CardContent className="space-y-3">
          {score && decision && (
            <>
              <div className="rounded-lg bg-bg-muted p-2">
                <div className="text-[10px] uppercase tracking-wider text-text-muted">
                  Comparable-sales range
                </div>
                <div className="text-sm font-medium text-text-primary">{decision.rangeText}</div>
              </div>

              {decision.monetaryFiguresAllowed ? (
                <div className="grid grid-cols-2 gap-3">
                  <div className="bg-bg-muted rounded-lg p-2">
                    <div className="text-[10px] text-text-muted uppercase tracking-wider">
                      Expected Value (estimate)
                    </div>
                    <div className="text-sm font-bold text-text-primary font-mono">
                      {euro(decision.expectedValue)}
                    </div>
                  </div>
                  <div className="bg-bg-muted rounded-lg p-2">
                    <div className="text-[10px] text-text-muted uppercase tracking-wider">
                      Confidence
                    </div>
                    <div
                      className="text-sm font-bold font-mono"
                      style={{
                        color:
                          score.confidence >= 0.5 ? 'var(--color-success)' : 'var(--color-warning)',
                      }}
                    >
                      {(score.confidence * 100).toFixed(0)}%
                    </div>
                  </div>
                  {decision.suggestedBuyMax !== null && (
                    <div className="bg-bg-muted rounded-lg p-2">
                      <div className="text-[10px] text-text-muted uppercase tracking-wider">
                        Buy Max
                      </div>
                      <div className="text-sm font-bold text-text-primary font-mono">
                        {euro(decision.suggestedBuyMax)}
                      </div>
                    </div>
                  )}
                  <div className="bg-bg-muted rounded-lg p-2">
                    <div className="text-[10px] text-text-muted uppercase tracking-wider">
                      List Price
                    </div>
                    <div className="text-sm font-bold text-accent font-mono">
                      {euro(decision.suggestedListPrice)}
                    </div>
                  </div>
                </div>
              ) : (
                <>
                  <p className="text-xs text-text-muted" role="note">
                    No monetary figure: {decision.missingEvidence.join('; ')}.
                  </p>
                  <div className="rounded-lg bg-bg-muted p-2">
                    <div className="text-[10px] uppercase tracking-wider text-text-muted">
                      Confidence
                    </div>
                    <div className="text-sm font-bold font-mono">
                      {(score.confidence * 100).toFixed(0)}%
                    </div>
                  </div>
                </>
              )}

              {(score.signalStatus ?? []).some(
                (signal) => signal.quality !== undefined && signal.quality !== 'measured',
              ) && (
                <div className="flex flex-wrap gap-1" aria-label="Signal quality">
                  {(score.signalStatus ?? [])
                    .filter(
                      (signal) => signal.quality !== undefined && signal.quality !== 'measured',
                    )
                    .map((signal) => (
                      <Badge key={signal.name} variant="outline" className="text-[10px]">
                        {signal.name}={signal.quality}
                      </Badge>
                    ))}
                </div>
              )}

              {score.breakdown && (
                <div className="space-y-2 pt-2 border-t border-border">
                  <ScoreGauge label="Intrinsic" value={score.breakdown.intrinsic.score} />
                  <ScoreGauge label="Commercial" value={score.breakdown.commercial.score} />
                  <ScoreGauge label="Market" value={score.breakdown.market.score} />
                  <ScoreGauge label="Expiry" value={score.breakdown.expiry.score} />
                </div>
              )}
            </>
          )}

          <div className="flex gap-2 mt-2">
            {onBuy &&
              candidate.status === 'recommended' &&
              decision?.suggestedBuyMax !== null &&
              decision?.suggestedBuyMax !== undefined && (
                <Button
                  variant="success"
                  size="sm"
                  className="flex-1"
                  onClick={() => setShowBuyDialog(true)}
                >
                  <ShoppingCart className="h-4 w-4 mr-1" />
                  Buy {euro(decision.suggestedBuyMax)}
                </Button>
              )}
            {score && <ShareButton domain={candidate.domain} />}
          </div>
        </CardContent>
      </Card>

      <AlertDialog open={showBuyDialog} onOpenChange={setShowBuyDialog}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Purchase {candidate.domain}</AlertDialogTitle>
            <AlertDialogDescription>
              This will open a purchase session for {candidate.domain} at up to{' '}
              {euro(decision?.suggestedBuyMax ?? null)}. Continue?
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction
              onClick={() => {
                onBuy?.(candidate.domain);
                setShowBuyDialog(false);
              }}
            >
              Proceed
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
}
