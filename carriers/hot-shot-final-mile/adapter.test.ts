import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { carrierIdFromName } from '../../core/catalog/hints.js';
import { detectCarrierMatch, parseTrackingInput } from '../../core/detection/index.js';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { adapter } from './adapter.js';

const fixture = (name: string) => readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8');
// The synthetic order's number, and an invented one the tracker holds nothing for.
const ORDER = '90101';
const UNKNOWN = '58316247';
const HOUSTON = '00090.cxtsoftware.net';
const DALLAS = '01100.cxtsoftware.net';
const AUSTIN = '01350.cxtsoftware.net';
const environment = (fetcher: typeof fetch) => ({ fetcher, recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });
/** A transport whose market tenants answer as given: a body, an HTTP status, or the not-found reply. */
const markets = (answers: Record<string, string | number> = {}) => vi.fn<typeof fetch>().mockImplementation(async (url) => {
  const answer = answers[new URL(String(url)).host] ?? fixture('not-found.json');
  return typeof answer === 'number' ? new Response('', { status: answer }) : new Response(answer, { status: 200 });
});
const hosts = (fetcher: ReturnType<typeof markets>) => fetcher.mock.calls.map(([url]) => new URL(String(url)).host).sort();

describe('Hot Shot Final Mile', () => {
  it('takes the courier\'s names, claims no shape and reads the number out of a link to any of its tenants', () => {
    for (const name of ['Hot Shot Final Mile', 'HotShot Final Mile']) expect(carrierIdFromName(name), name).toBe('hot-shot-final-mile');
    expect(detectCarrierMatch(ORDER).candidates ?? []).not.toContain('hot-shot-final-mile');
    for (const host of [HOUSTON, DALLAS, AUSTIN]) {
      expect(parseTrackingInput(`https://${host}/rapidship/#/track-order;trackingId=${ORDER}`), host)
        .toMatchObject({ trackingNumber: ORDER, carrier: 'hot-shot-final-mile' });
    }
  });

  it('searches every market\'s tenant at once and reads the order the one holding it gives', async () => {
    const fetcher = markets({ [DALLAS]: fixture('found.json') });
    const result = await adapter(environment(fetcher)).track({ number: ` ${ORDER} ` });
    expect(result.events!.map(({ time, location, description, stage }) => [time, location, description, stage])).toEqual([
      ['2026-11-30T21:47:09.000Z', 'EXAMPLE TOWN, TX', 'Delivered', 'delivered'],
      ['2026-11-30T18:05:31.000Z', 'EXAMPLE CITY, TX', 'Picked up', 'accepted'],
      ['2026-11-30T16:12:00.000Z', undefined, 'Ordered', 'registered'],
    ]);
    expect(result).toMatchObject({ status: 'delivered', last_update: '2026-11-30T21:47:09.000Z', expected_delivery: null });
    expect(hosts(fetcher)).toEqual([HOUSTON, DALLAS, AUSTIN].sort());
    for (const [url, init] of fetcher.mock.calls) {
      const sent = new URL(String(url));
      expect(sent.pathname).toBe('/CxtWebService/CXTWCF.svc/v2/Shipments/Summaries');
      expect(Object.fromEntries(sent.searchParams)).toMatchObject({ trackingType: 'TRACKING', pageNum: '1', pageSize: '12' });
      expect(init).toMatchObject({ method: 'POST', body: `"${ORDER}"`, redirect: 'manual' });
      expect(init!.headers).toMatchObject({ CallingApplication: 'Rapidship', Origin: sent.origin, Referer: `${sent.origin}/rapidship/` });
    }
  });

  it('reads not found only when every tenant holds nothing, and an order on two tenants as inconclusive', async () => {
    await expect(adapter(environment(markets())).track({ number: UNKNOWN })).rejects.toMatchObject({ kind: 'not_found', provider: 'Hot Shot Final Mile' });
    await expect(adapter(environment(markets())).recognize!(UNKNOWN)).resolves.toEqual({ known: false });
    // A tenant that cannot be read may hold the order.
    await expect(adapter(environment(markets({ [AUSTIN]: 403 }))).track({ number: UNKNOWN })).rejects.toMatchObject({ kind: 'transport' });
    await expect(adapter(environment(markets({ [HOUSTON]: 429 }))).track({ number: UNKNOWN })).rejects.toMatchObject({ kind: 'rate_limited' });
    // A tenant that cannot be read does not hide the order another one gives.
    await expect(adapter(environment(markets({ [HOUSTON]: fixture('found.json'), [DALLAS]: 403 }))).track({ number: ORDER }))
      .resolves.toMatchObject({ status: 'delivered' });
    await expect(adapter(environment(markets({ [HOUSTON]: fixture('found.json'), [AUSTIN]: fixture('found.json') }))).track({ number: ORDER }))
      .rejects.toMatchObject({ kind: 'indeterminate' });
  });

  it('sends nothing for a number the tracker cannot be asked for', async () => {
    const fetcher = vi.fn<typeof fetch>();
    for (const number of ['123', 'ABCDEFG', '4100,0123', `A${'1'.repeat(30)}`]) {
      await expect(adapter(environment(fetcher)).track({ number }), number).rejects.toMatchObject({ kind: 'invalid_input' });
    }
    expect(fetcher).not.toHaveBeenCalled();
  });
});
