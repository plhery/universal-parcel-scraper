import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { statusMapAnswer } from '../../core/catalog/statusMaps.js';
import { detectCarrierMatch } from '../../core/detection/index.js';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { createTracker } from '../../facade/index.js';
import { adapter, RrExpressTracker } from './adapter.js';
import { normalizeRrExpressNumber, parseRrExpress, RR_EXPRESS_TRACKER } from './parser.js';
import { rrExpressStage, statusMap } from './status.js';
import statuses from './statuses.json' with { type: 'json' };

// The Trustpilot sample in numbers.json, whose reply is returned.html.
const RETURNED = '711952411623';
// The archived TCK Express sample in numbers.json, whose reply is not-found.html.
const UNKNOWN = '1125870563';

const fixture = (name: string) => readFileSync(new URL(`./fixtures/${name}.html`, import.meta.url), 'utf8');
const reply = (body: string, init: ResponseInit = {}) => new Response(body, { ...init, headers: { 'Content-Type': 'text/html; charset=utf-8', ...init.headers } });
const carrier = (fetcher: typeof fetch) => adapter({ fetcher, recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });
const lookup = (body: string, init?: ResponseInit, number = RETURNED) =>
  carrier(vi.fn<typeof fetch>().mockResolvedValue(reply(body, init))).track({ number });

describe('RR Express HTTP adapter', () => {
  it('reads RR’s page for the whole number once, under its member id, through the supplied transport', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(reply(fixture('returned')));
    const recorder = { ...NOOP_RECORDER, step: vi.fn(), lookup: vi.fn() };
    await expect(new RrExpressTracker({ fetcher, recorder, userAgent: 'SyntheticHost/1.0' }).fetch(' 7119 5241 1623 ', { budgetMs: 1000.5 }))
      .resolves.toMatchObject({ current_stage: 'in_transit' });
    expect(fetcher).toHaveBeenCalledTimes(1);
    const [url, init] = fetcher.mock.calls[0]!;
    expect(String(url)).toBe(`${RR_EXPRESS_TRACKER}?stid=rr&cn=${RETURNED}`);
    expect(String(url)).toMatch(/^https:\/\/tracking\.frontierforce\.com\/go\/plm-tracking\?/);
    expect(init).toMatchObject({ method: 'GET', redirect: 'manual', signal: expect.any(AbortSignal),
      headers: { Accept: 'text/html,application/xhtml+xml', 'User-Agent': 'SyntheticHost/1.0' } });
    expect(recorder.step).toHaveBeenCalledWith(expect.objectContaining({ carrier: 'rr-express-sg', step: 'direct', outcome: 'ok' }));
    expect(recorder.lookup).toHaveBeenCalledTimes(1);
  });

  it('dates the scans on Singapore’s clock and reads the hand-back after a failed attempt as a movement', () => {
    const result = parseRrExpress(fixture('returned'), RETURNED);
    expect(result).toMatchObject({ current_stage: 'in_transit', current_stage_source: 'carrier_map',
      last_status_text: 'Shipment Returned to Sending Station', last_update: '2021-12-29T09:21:00+08:00', expected_delivery: null, destination_country: 'SG',
      service_name: 'Domestic Parcel' });
    // Singapore is the country, and names no town.
    expect(result).not.toHaveProperty('receiver_address');
    expect(result.events!.map((event) => [event.time, event.provider_code, event.stage ?? null, event.location, event.description])).toEqual([
      ['2021-12-29T09:21:00+08:00', '45', 'in_transit', 'SINGAPORE', 'Shipment Returned to Sending Station'],
      ['2021-12-28T13:46:00+08:00', '18', 'failed_attempt', 'SINGAPORE', 'Delivery Attempted - No One Available/Home'],
      ['2021-12-28T08:04:00+08:00', '15', 'out_for_delivery', 'SINGAPORE', 'Out for Delivery'],
      ['2021-12-27T17:30:00+08:00', '3', 'in_transit', 'SINGAPORE', 'In Transit to Hub'],
      ['2021-12-27T17:15:00+08:00', '4', 'in_transit', 'SINGAPORE', 'Arrived Hub'],
    ]);
    expect(result.events!.every((event) => !event.local_time)).toBe(true);
    // The sender's reference is not kept.
    expect(JSON.stringify(result)).not.toMatch(/131510698/);
  });

  it('counts a history only when every scan names the number asked', () => {
    expect(() => parseRrExpress(fixture('returned'), '711952411624'))
      .toThrow(expect.objectContaining({ kind: 'indeterminate', message: 'RR Express answered for another shipment' }));
    const mixed = fixture('returned').replace(`$(".cn").html("${RETURNED}");`, `$(".cn").html("${UNKNOWN}");`);
    expect(() => parseRrExpress(mixed, RETURNED)).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
  });

  it('rejects a changed page', () => {
    const page = fixture('returned');
    for (const changed of [
      '<html><title>GETOnline</title></html>',
      page.replace('function js_getTrack()', 'function js_getTracking()'),
      page.replace('$(".trackingstatus-connote").show();', '').replace(/\$\("\.cn"\)\.html\("\d+"\);/g, ''),
      page.replace('29 Dec 2021</span>', '2021-12-29</span>'),
      page.replace('09:21 AM</span>', '09:21</span>'),
      page.replace(/langtag="event_' \+ 45\+'">' \+ "Shipment Returned to Sending Station"/, 'langtag="event_\' + 45+\'">\' + ""'),
      page.replace('var sno = 0;', 'var sno = 0;\n            $(".no-trackingstatus").show();'),
    ]) {
      expect(() => parseRrExpress(changed, RETURNED)).toThrow(expect.objectContaining({ kind: 'schema' }));
    }
  });

  it('keeps an unknown number, a moved route, a block page, an empty page and a broken page apart', async () => {
    await expect(lookup(fixture('not-found'), {}, UNKNOWN)).rejects.toMatchObject({ kind: 'not_found' });
    await expect(lookup(fixture('not-found'), { status: 404 })).rejects.toMatchObject({ kind: 'transport' });
    await expect(lookup('', { status: 302, headers: { Location: '/tracking_search.aspx?stid=rr' } })).rejects.toMatchObject({ kind: 'transport' });
    await expect(lookup('<html><head><title>Access Denied</title></head><body>Request Rejected</body></html>'))
      .rejects.toMatchObject({ kind: 'challenge' });
    await expect(lookup('')).rejects.toMatchObject({ kind: 'indeterminate' });
    await expect(lookup('<html><title>GETOnline</title></html>')).rejects.toMatchObject({ kind: 'schema' });
  });

  it.each([[403, 'challenge'], [429, 'rate_limited'], [500, 'indeterminate'], [503, 'maintenance']] as const)(
    'preserves HTTP %s as %s', async (status, kind) => {
      const fetcher = vi.fn<typeof fetch>().mockImplementation(async () => new Response('', { status }));
      await expect(carrier(fetcher).track({ number: RETURNED })).rejects.toMatchObject({ kind });
      expect(fetcher).toHaveBeenCalledTimes(1);
    });

  it('sends a read that did not reach the tracker once more', async () => {
    const fetcher = vi.fn<typeof fetch>().mockRejectedValueOnce(new TypeError('fetch failed'))
      .mockResolvedValueOnce(reply(fixture('returned')));
    await expect(carrier(fetcher).track({ number: RETURNED }, { budgetMs: 2000 })).resolves.toMatchObject({ current_stage: 'in_transit' });
    expect(fetcher).toHaveBeenCalledTimes(2);
  });

  it('sends only a whole reference: no short one, pattern, punctuation or placeholder', async () => {
    const fetcher = vi.fn<typeof fetch>();
    for (const number of ['7119524', '711952411623000000000', '71195241162%', '71195241162*', 'ABCDEFGHIJ', '000000000000']) {
      await expect(carrier(fetcher).track({ number }), number).rejects.toMatchObject({ kind: 'invalid_input' });
      await expect(carrier(fetcher).recognize!(number), number).resolves.toEqual({ known: false });
    }
    await expect(carrier(fetcher).track({ number: RETURNED }, { signal: AbortSignal.abort(new Error('cancelled')) })).rejects.toThrow('cancelled');
    expect(fetcher).not.toHaveBeenCalled();
    expect(normalizeRrExpressNumber('7119-5241-1623')).toBe(RETURNED);
    expect(normalizeRrExpressNumber('zz0000000001')).toBe('ZZ0000000001');
  });

  it('recognizes a known number by its last scan and an unknown one by the tracker’s notice', async () => {
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async (url) =>
      reply(fixture(String(url).endsWith(RETURNED) ? 'returned' : 'not-found')));
    await expect(carrier(fetcher).recognize!(RETURNED)).resolves.toEqual({ known: true, lastActivityAt: '2021-12-29T01:21:00.000Z' });
    await expect(carrier(fetcher).recognize!(UNKNOWN)).resolves.toEqual({ known: false });
  });

  it('routes a number filed under RR Express to the adapter', async () => {
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async () => reply(fixture('returned')));
    const tracker = createTracker({ fetcher, providers: [], env: {} });
    await expect(tracker.track({ number: RETURNED, carrier: 'rr-express-sg' }, { budgetMs: 3000 }))
      .resolves.toMatchObject({ carrier: 'rr-express-sg', source: 'rr-express-sg', result: { current_stage: 'in_transit' } });
    expect(fetcher.mock.calls.some(([url]) => String(url).startsWith(RR_EXPRESS_TRACKER))).toBe(true);
  });
});

describe('RR Express numbers', () => {
  it('claims no bare digits: other carriers print them too', () => {
    for (const number of [RETURNED, UNKNOWN]) {
      const match = detectCarrierMatch(number);
      expect(match.carrier).not.toBe('rr-express-sg');
      expect(match.candidates).not.toContain('rr-express-sg');
    }
  });
});

describe('RR Express status vocabulary', () => {
  it('records every event number the map knows with the stage it gives', () => {
    for (const entry of statuses.entries as { code: string; wording: string; stage?: string; unmapped?: boolean }[]) {
      if (entry.unmapped) {
        expect(statusMap.stage(entry.code, entry.wording.toLowerCase()), entry.code).toBeUndefined();
        expect(rrExpressStage(entry.code, entry.wording), entry.code).toBeNull();
        expect(statusMapAnswer({ carrier: 'rr-express-sg', providerCode: entry.code, description: entry.wording }), entry.code)
          .toMatchObject({ kind: 'intentional_gap' });
        continue;
      }
      expect(statusMap.stage(entry.code, entry.wording.toLowerCase()), entry.wording).toBe(entry.stage);
      expect(rrExpressStage(entry.code, entry.wording)?.stage, entry.wording).toBe(entry.stage);
    }
    expect(statusMapAnswer({ carrier: 'rr-express-sg', providerCode: '999', description: 'Synthetic note' })).toEqual({ kind: 'unknown' });
    // An event number the map does not know falls to the shared wording rules.
    expect(rrExpressStage('999', 'Out for Delivery')).toEqual({ stage: 'out_for_delivery', source: 'wording:language' });
    expect(rrExpressStage('999', 'Synthetic note')).toBeNull();
  });
});
