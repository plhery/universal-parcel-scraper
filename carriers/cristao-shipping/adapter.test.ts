import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { adapter, CristaoTracker } from './adapter.js';
import { normalizeCristaoNumber, parseCristao, CRISTAO_TRACKER } from './parser.js';

// SkyQuick’s public sample, which Cristao’s records do not hold: not-found.html is the reply.
const UNKNOWN = '711952411623';

const fixture = (name: string) => readFileSync(new URL(`./fixtures/${name}.html`, import.meta.url), 'utf8');
// Another GETOnline member’s reply with a history, read under Cristao’s id to check the wiring.
const network = () => readFileSync(new URL('../rr-express-sg/fixtures/returned.html', import.meta.url), 'utf8');
const reply = (body: string, init: ResponseInit = {}) => new Response(body, { ...init, headers: { 'Content-Type': 'text/html; charset=utf-8', ...init.headers } });
const carrier = (fetcher: typeof fetch) => adapter({ fetcher, recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });
const lookup = (body: string, init?: ResponseInit, number = UNKNOWN) =>
  carrier(vi.fn<typeof fetch>().mockResolvedValue(reply(body, init))).track({ number });

describe('Cristao Shipping & Marine Logistics HTTP adapter', () => {
  it('reads Cristao’s page for the whole number once, under its member id, through the supplied transport', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(reply(fixture('not-found')));
    const recorder = { ...NOOP_RECORDER, step: vi.fn(), lookup: vi.fn() };
    await expect(new CristaoTracker({ fetcher, recorder, userAgent: 'SyntheticHost/1.0' }).fetch(' 7119 5241 1623 ', { budgetMs: 1000.5 }))
      .rejects.toMatchObject({ kind: 'not_found' });
    expect(fetcher).toHaveBeenCalledTimes(1);
    const [url, init] = fetcher.mock.calls[0]!;
    expect(String(url)).toBe(`${CRISTAO_TRACKER}?stid=cristao&cn=${UNKNOWN}`);
    expect(String(url)).toMatch(/^https:\/\/tracking\.frontierforce\.com\/go\/plm-tracking\?/);
    expect(init).toMatchObject({ method: 'GET', redirect: 'manual', signal: expect.any(AbortSignal),
      headers: { Accept: 'text/html,application/xhtml+xml', 'User-Agent': 'SyntheticHost/1.0' } });
    expect(recorder.step).toHaveBeenCalledWith(expect.objectContaining({ carrier: 'cristao-shipping', step: 'direct' }));
  });

  it('stages a GETOnline history by the network’s event numbers and keeps every scan’s own clock', () => {
    const result = parseCristao(network(), UNKNOWN);
    expect(result).toMatchObject({ current_stage: 'failed_attempt', current_stage_source: 'carrier_map', destination_country: 'SG', service_name: 'Domestic Parcel' });
    expect(result.events!.map((event) => [event.time, event.provider_code, event.stage ?? null])).toEqual([
      ['2021-12-29T09:21:00+08:00', '45', null],
      ['2021-12-28T13:46:00+08:00', '18', 'failed_attempt'],
      ['2021-12-28T08:04:00+08:00', '15', 'out_for_delivery'],
      ['2021-12-27T17:30:00+08:00', '3', 'in_transit'],
      ['2021-12-27T17:15:00+08:00', '4', 'in_transit'],
    ]);
    expect(() => parseCristao(network(), '711952411624')).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
  });

  it('keeps an unknown number, a moved route, a block page, an empty page and a broken page apart', async () => {
    await expect(lookup(fixture('not-found'))).rejects.toMatchObject({ kind: 'not_found' });
    await expect(lookup(fixture('not-found'), { status: 404 })).rejects.toMatchObject({ kind: 'transport' });
    await expect(lookup('', { status: 302, headers: { Location: '/tracking_search.aspx?stid=cristao' } })).rejects.toMatchObject({ kind: 'transport' });
    await expect(lookup('<html><head><title>Access Denied</title></head><body>Request Rejected</body></html>'))
      .rejects.toMatchObject({ kind: 'challenge' });
    await expect(lookup('')).rejects.toMatchObject({ kind: 'indeterminate' });
    await expect(lookup('<html><title>GETOnline</title></html>')).rejects.toMatchObject({ kind: 'schema' });
    await expect(lookup(fixture('not-found').replace('function js_getTrack()', 'function js_getTracking()'))).rejects.toMatchObject({ kind: 'schema' });
  });

  it.each([[403, 'challenge'], [429, 'rate_limited'], [500, 'indeterminate'], [503, 'maintenance']] as const)(
    'preserves HTTP %s as %s', async (status, kind) => {
      const fetcher = vi.fn<typeof fetch>().mockImplementation(async () => new Response('', { status }));
      await expect(carrier(fetcher).track({ number: UNKNOWN })).rejects.toMatchObject({ kind });
      expect(fetcher).toHaveBeenCalledTimes(1);
    });

  it('sends a read that did not reach the tracker once more', async () => {
    const fetcher = vi.fn<typeof fetch>().mockRejectedValueOnce(new TypeError('fetch failed'))
      .mockResolvedValueOnce(reply(fixture('not-found')));
    await expect(carrier(fetcher).track({ number: UNKNOWN }, { budgetMs: 2000 })).rejects.toMatchObject({ kind: 'not_found' });
    expect(fetcher).toHaveBeenCalledTimes(2);
  });

  it('sends only a whole reference: no short one, pattern, punctuation or placeholder', async () => {
    const fetcher = vi.fn<typeof fetch>();
    for (const number of ['7119524', '711952411623000000000', '71195241162%', '71195241162*', 'ABCDEFGHIJ', '000000000000']) {
      await expect(carrier(fetcher).track({ number }), number).rejects.toMatchObject({ kind: 'invalid_input' });
      await expect(carrier(fetcher).recognize!(number), number).resolves.toEqual({ known: false });
    }
    await expect(carrier(fetcher).track({ number: UNKNOWN }, { signal: AbortSignal.abort(new Error('cancelled')) })).rejects.toThrow('cancelled');
    expect(fetcher).not.toHaveBeenCalled();
    expect(normalizeCristaoNumber('7119-5241-1623')).toBe(UNKNOWN);
    expect(normalizeCristaoNumber('zz0000000001')).toBe('ZZ0000000001');
  });

  it('recognizes an unknown number by the tracker’s notice', async () => {
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async () => reply(fixture('not-found')));
    await expect(carrier(fetcher).recognize!(UNKNOWN)).resolves.toEqual({ known: false });
  });
});
