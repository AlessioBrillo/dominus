// SPDX-License-Identifier: AGPL-3.0-only
import { describe, it, expect, vi } from 'vitest';
import { EcbFxRateProvider, parseEcbDailyXml } from '../ecb-fx-rate-provider.js';

// Quoted with apostrophes, like the live document.
const XML = `<?xml version="1.0" encoding="UTF-8"?>
<gesmes:Envelope xmlns:gesmes="http://www.gesmes.org/xml/2002-08-01" xmlns="http://www.ecb.int/vocabulary/2002-08-01/eurofxref">
  <Cube>
    <Cube time='2026-12-16'>
      <Cube currency='USD' rate='1.1745'/>
      <Cube currency='GBP' rate='0.8421'/>
      <Cube currency='JPY' rate='179.20'/>
    </Cube>
  </Cube>
</gesmes:Envelope>`;

function response(body: string, ok = true, status = 200): Response {
  return {
    ok,
    status,
    text: () => Promise.resolve(body),
  } as unknown as Response;
}

describe('parseEcbDailyXml', () => {
  it('reads the reference date and every quoted rate', () => {
    expect(parseEcbDailyXml(XML)).toEqual({
      date: '2026-12-16',
      rates: { USD: 1.1745, GBP: 0.8421, JPY: 179.2 },
    });
  });

  it('returns undefined for a document with no dated cube', () => {
    expect(parseEcbDailyXml('<Envelope></Envelope>')).toBeUndefined();
  });

  it('returns undefined when the date is not a real calendar date', () => {
    expect(
      parseEcbDailyXml('<Cube time="2026-13-45"><Cube currency="USD" rate="1.1"/></Cube>'),
    ).toBeUndefined();
  });

  it('returns undefined when no valid rate is present', () => {
    expect(
      parseEcbDailyXml('<Cube time="2026-12-16"><Cube currency="USD" rate="0"/></Cube>'),
    ).toBeUndefined();
  });
});

describe('EcbFxRateProvider', () => {
  it('answers EUR with rate 1 without fetching', async () => {
    const fetchImpl = vi.fn();
    const provider = new EcbFxRateProvider({
      fetchImpl,
      now: (): number => Date.parse('2026-12-17T09:00:00Z'),
    });

    const quote = await provider.getRate('EUR');

    expect(quote).toEqual({ currency: 'EUR', rate: 1, date: '2026-12-17' });
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it('fetches the daily document once and reuses it within the TTL', async () => {
    const fetchImpl = vi.fn(() => Promise.resolve(response(XML)));
    const provider = new EcbFxRateProvider({
      fetchImpl,
      ttlMs: 60_000,
      now: (): number => Date.parse('2026-12-17T09:00:00Z'),
    });

    const first = await provider.getRate('usd');
    const second = await provider.getRate('USD');

    expect(first).toEqual({ currency: 'USD', rate: 1.1745, date: '2026-12-16' });
    expect(second).toEqual(first);
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });

  it('returns undefined for a currency the ECB does not publish', async () => {
    const provider = new EcbFxRateProvider({
      fetchImpl: vi.fn(() => Promise.resolve(response(XML))),
    });

    expect(await provider.getRate('XYZ')).toBeUndefined();
  });

  it('returns undefined for an invalid currency code without fetching', async () => {
    const fetchImpl = vi.fn();
    const provider = new EcbFxRateProvider({ fetchImpl });

    expect(await provider.getRate('US')).toBeUndefined();
    expect(await provider.getRate('')).toBeUndefined();
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it('returns undefined when the source fails and no snapshot exists', async () => {
    const provider = new EcbFxRateProvider({
      fetchImpl: vi.fn(() => Promise.resolve(response('', false, 503))),
    });

    expect(await provider.getRate('USD')).toBeUndefined();
  });

  it('returns undefined when the document cannot be parsed', async () => {
    const provider = new EcbFxRateProvider({
      fetchImpl: vi.fn(() => Promise.resolve(response('<html>maintenance</html>'))),
    });

    expect(await provider.getRate('USD')).toBeUndefined();
  });

  it('keeps the last dated snapshot when a refresh fails', async () => {
    let now = Date.parse('2026-12-17T09:00:00Z');
    let calls = 0;
    const fetchImpl = vi.fn(() => {
      calls += 1;
      return calls === 1
        ? Promise.resolve(response(XML))
        : Promise.reject(new Error('network down'));
    });
    const provider = new EcbFxRateProvider({ fetchImpl, ttlMs: 1_000, now: (): number => now });

    expect(await provider.getRate('USD')).toEqual({
      currency: 'USD',
      rate: 1.1745,
      date: '2026-12-16',
    });

    now += 5_000;
    // Stale but dated evidence is still honest; the date says how old it is.
    expect(await provider.getRate('USD')).toEqual({
      currency: 'USD',
      rate: 1.1745,
      date: '2026-12-16',
    });
    expect(fetchImpl).toHaveBeenCalledTimes(2);
  });

  it('does not serve the snapshot after the caller aborts', async () => {
    const controller = new AbortController();
    controller.abort();
    const provider = new EcbFxRateProvider({
      fetchImpl: vi.fn(() => Promise.reject(new Error('aborted'))),
    });

    expect(await provider.getRate('USD', controller.signal)).toBeUndefined();
  });
});
