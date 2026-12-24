import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import rrNumbers from '../rr-express-sg/numbers.json' with { type: 'json' };
import { adapter, LymansTracker } from './adapter.js';
import { normalizeLymansNumber, parseLymans, LYMANS_TRACKER } from './parser.js';

// RR Express's Trustpilot sample, whose reply is RR's returned.html and which LYMANS's records do not hold.
const SAMPLE = rrNumbers.records.find((record) => record.source.url.includes('trustpilot'))!.number;
// Every GETOnline member's page answers an unknown number with the same markup: LYMANS's reply
// matches RR Express's not-found.html line for line, so the tests read that one.
const network = (name: 'not-found' | 'returned') => readFileSync(new URL(`../rr-express-sg/fixtures/${name}.html`, import.meta.url), 'utf8');
const reply = (body: string, init: ResponseInit = {}) => new Response(body, { ...init, headers: { 'Content-Type': 'text/html; charset=utf-8', ...init.headers } });
const carrier = (fetcher: typeof fetch) => adapter({ fetcher, recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });
const lookup = (body: string, init?: ResponseInit, number = SAMPLE) =>
  carrier(vi.fn<typeof fetch>().mockResolvedValue(reply(body, init))).track({ number });

describe('LYMANS Courier Logistic HTTP adapter', () => {
  it('reads LYMANS’s page for the whole number once, under its member id, through the supplied transport', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(reply(network('not-found')));
    const recorder = { ...NOOP_RECORDER, step: vi.fn(), lookup: vi.fn() };
    await expect(new LymansTracker({ fetcher, recorder, userAgent: 'SyntheticHost/1.0' }).fetch(` ${SAMPLE.slice(0, 4)} ${SAMPLE.slice(4)} `, { budgetMs: 1000.5 }))
      .rejects.toMatchObject({ kind: 'not_found' });
    expect(fetcher).toHaveBeenCalledTimes(1);
    const [url, init] = fetcher.mock.calls[0]!;
    expect(String(url)).toBe(`${LYMANS_TRACKER}?stid=lymans&cn=${SAMPLE}`);
    expect(String(url)).toMatch(/^https:\/\/tracking\.frontierforce\.com\/go\/plm-tracking\?/);
    expect(init).toMatchObject({ method: 'GET', redirect: 'manual', signal: expect.any(AbortSignal),
      headers: { Accept: 'text/html,application/xhtml+xml', 'User-Agent': 'SyntheticHost/1.0' } });
    expect(recorder.step).toHaveBeenCalledWith(expect.objectContaining({ carrier: 'lymans', step: 'direct' }));
  });

  it('stages a GETOnline history by the network’s event numbers and keeps every scan’s own clock', () => {
    const result = parseLymans(network('returned'), SAMPLE);
    expect(result).toMatchObject({ current_stage: 'failed_attempt', current_stage_source: 'carrier_map', destination_country: 'SG', service_name: 'Domestic Parcel' });
    expect(result.events!.map((event) => [event.time, event.provider_code, event.stage ?? null])).toEqual([
      ['2021-12-29T09:21:00+08:00', '45', null],
      ['2021-12-28T13:46:00+08:00', '18', 'failed_attempt'],
      ['2021-12-28T08:04:00+08:00', '15', 'out_for_delivery'],
      ['2021-12-27T17:30:00+08:00', '3', 'in_transit'],
      ['2021-12-27T17:15:00+08:00', '4', 'in_transit'],
    ]);
    expect(() => parseLymans(network('returned'), `${SAMPLE.slice(0, -1)}${SAMPLE.endsWith('9') ? '8' : '9'}`)).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
  });

  it('keeps an unknown number, a moved route, a block page, an empty page and a broken page apart', async () => {
    await expect(lookup(network('not-found'))).rejects.toMatchObject({ kind: 'not_found' });
    await expect(lookup(network('not-found'), { status: 404 })).rejects.toMatchObject({ kind: 'transport' });
    await expect(lookup('', { status: 302, headers: { Location: '/error500.html' } })).rejects.toMatchObject({ kind: 'transport' });
    await expect(lookup('<html><head><title>Access Denied</title></head><body>Request Rejected</body></html>'))
      .rejects.toMatchObject({ kind: 'challenge' });
    await expect(lookup('')).rejects.toMatchObject({ kind: 'indeterminate' });
    await expect(lookup('<html><title>GETOnline</title></html>')).rejects.toMatchObject({ kind: 'schema' });
    await expect(lookup(network('not-found').replace('function js_getTrack()', 'function js_getTracking()'))).rejects.toMatchObject({ kind: 'schema' });
  });

  it.each([[403, 'challenge'], [429, 'rate_limited'], [500, 'indeterminate'], [503, 'maintenance']] as const)(
    'preserves HTTP %s as %s', async (status, kind) => {
      const fetcher = vi.fn<typeof fetch>().mockImplementation(async () => new Response('', { status }));
      await expect(carrier(fetcher).track({ number: SAMPLE })).rejects.toMatchObject({ kind });
      expect(fetcher).toHaveBeenCalledTimes(1);
    });

  it('sends a read that did not reach the tracker once more', async () => {
    const fetcher = vi.fn<typeof fetch>().mockRejectedValueOnce(new TypeError('fetch failed'))
      .mockResolvedValueOnce(reply(network('not-found')));
    await expect(carrier(fetcher).track({ number: SAMPLE }, { budgetMs: 2000 })).rejects.toMatchObject({ kind: 'not_found' });
    expect(fetcher).toHaveBeenCalledTimes(2);
  });

  it('sends only a whole reference: no short one, pattern, punctuation or placeholder', async () => {
    const fetcher = vi.fn<typeof fetch>();
    for (const number of ['LY1234', `ZZ${'1'.repeat(19)}`, 'LY123456%', 'LY123456*', 'ABCDEFGHIJ', '0'.repeat(12)]) {
      await expect(carrier(fetcher).track({ number }), number).rejects.toMatchObject({ kind: 'invalid_input' });
      await expect(carrier(fetcher).recognize!(number), number).resolves.toEqual({ known: false });
    }
    await expect(carrier(fetcher).track({ number: SAMPLE }, { signal: AbortSignal.abort(new Error('cancelled')) })).rejects.toThrow('cancelled');
    expect(fetcher).not.toHaveBeenCalled();
    expect(normalizeLymansNumber('zzly-0000-17')).toBe('ZZLY000017');
  });

  it('recognizes an unknown number by the tracker’s notice', async () => {
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async () => reply(network('not-found')));
    await expect(carrier(fetcher).recognize!(SAMPLE)).resolves.toEqual({ known: false });
  });
});
