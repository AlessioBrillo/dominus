// SPDX-License-Identifier: AGPL-3.0-only
import { useState } from 'react';
import { checkRenewals, type RenewalCheckResult } from '@/api/renewal-check';
import { shareScore } from '@/api/public';
import { verdictLabel } from '@/lib/verdict';
import { Button } from '@/components/ui/button';

const SAMPLE = [
  'vintagecoffee.com, 12',
  'oldmaproom.net, 15',
  'best-cheap-deals-4u.info, 24',
  'solarpanelguide.org, 14',
  'xk7qzt.io, 39',
].join('\n');

/** "domain, cost" per line; lines without a number are ignored. */
function parseRows(text: string) {
  return text
    .split('\n')
    .map((line) => line.split(',').map((part) => part.trim()))
    .filter(([domain, cost]) => domain && cost && !Number.isNaN(Number(cost)))
    .slice(0, 10)
    .map(([domain, cost]) => ({ domain: domain!.toLowerCase(), renewalCost: Number(cost) }));
}

const failure = (err: unknown) => (err instanceof Error ? err.message : 'The check failed');

/** Keep/drop on a pasted or sample list, and a single-name score. Stores nothing. */
export function RenewalDemo() {
  const [text, setText] = useState('');
  const [name, setName] = useState('');
  const [result, setResult] = useState<RenewalCheckResult | null>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  const run = async (input: string) => {
    const rows = parseRows(input);
    setError('');
    setResult(null);
    if (rows.length === 0) {
      setError('Write one "domain, renewal cost" per line, for example: example.com, 12');
      return;
    }
    setBusy(true);
    try {
      setResult(await checkRenewals(rows));
    } catch (err) {
      setError(failure(err));
    } finally {
      setBusy(false);
    }
  };

  const score = async () => {
    setError('');
    try {
      window.location.assign((await shareScore(name.trim().toLowerCase())).url);
    } catch (err) {
      setError(failure(err));
    }
  };

  return (
    <div className="space-y-3 text-left">
      <label htmlFor="demo-rows" className="block text-sm font-medium text-text-primary">
        Up to 10 domains, one per line: domain, renewal cost
      </label>
      <textarea
        id="demo-rows"
        value={text}
        onChange={(event) => setText(event.target.value)}
        rows={5}
        placeholder="example.com, 12"
        className="w-full rounded-lg border border-border bg-bg-elevated px-3 py-2 text-sm text-text-primary"
      />
      <div className="flex flex-wrap gap-2">
        <Button type="button" disabled={busy} onClick={() => void run(text)}>
          {busy ? 'Checking…' : 'Check renewals'}
        </Button>
        <Button
          type="button"
          variant="outline"
          disabled={busy}
          onClick={() => {
            setText(SAMPLE);
            void run(SAMPLE);
          }}
        >
          Try a sample list
        </Button>
      </div>
      <p className="text-xs text-text-muted">
        Nothing is saved. Without dates, each name is treated as renewing within 30 days.
      </p>
      {error && (
        <p role="alert" className="text-xs text-danger">
          {error}
        </p>
      )}
      {result && (
        <div role="status" className="space-y-2">
          <ul className="space-y-1 text-sm">
            {result.rows.map((row) => (
              <li key={row.domain} className="rounded border border-border px-3 py-2">
                <span className="font-mono">{row.domain}</span>{' '}
                <strong className="uppercase">{verdictLabel(row.verdict)}</strong>
                <span className="block text-xs text-text-muted">{row.reason}</span>
              </li>
            ))}
          </ul>
          <p className="text-sm text-text-primary">
            Renewals you would skip: {result.projectedSaving.toFixed(2)} (projection, same currency
            as your costs)
          </p>
        </div>
      )}
      <form
        className="flex gap-2 pt-2"
        onSubmit={(event) => {
          event.preventDefault();
          void score();
        }}
      >
        <input
          aria-label="Domain to score"
          value={name}
          onChange={(event) => setName(event.target.value)}
          placeholder="Or score one name: example.com"
          className="min-w-0 flex-1 rounded-lg border border-border bg-bg-elevated px-3 py-2 text-sm"
        />
        <Button type="submit" variant="outline" disabled={!name.trim()}>
          Score
        </Button>
      </form>
    </div>
  );
}
