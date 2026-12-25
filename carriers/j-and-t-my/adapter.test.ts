import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { detectCarrierMatch, parseTrackingInput } from '../../core/detection/index.js';
import { CARRIERS } from '../../core/catalog/index.js';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { TrawlClient } from '../../core/transport/trawl.js';
import { dateLocalClocks } from '../../places/clocks.js';
import { placesForEvents } from '../../places/index.js';
import { viewerText } from '../../testing/viewerText.js';
import { adapter, JAndTMyTracker, JT_MY_LOOKUP, jtMyPageUrl } from './adapter.js';
import { normalizeJtMyNumber, parseJtMy } from './parser.js';
import { statusMap } from './status.js';
import statuses from './statuses.json' with { type: 'json' };

const NUMBER = '632206827468';
const WANTED = '680999999999997';
const text = (name: string) => readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8');
type Scan = readonly [time: string, label: string, place: string, sentence: string];
/** A reply with these days, each a date and its scans, newest first. */
const reply = (days: readonly (readonly [day: string, scans: readonly Scan[]])[], number = WANTED) => `<div class="accordion"><div class="accordion-item">
  <div class="accordion-header"><div class="fw-bold">${number}&zwj;</div></div><div class="accordion-body"><div>${days.map(([day, scans]) => `
  <div class="row"><div><div class="text-sm-end fs-5">${day}</div></div></div><div class="container">${scans.map(([time, label, place, sentence]) => `
    <div class="row"><div class="col-4"><div class="fw-b mt-3">${time}</div></div><div class="col-7 my-3">
      <div class="d-flex"><span class="fw-bold me-3">${label}</span><span class="small text-muted">${place}</span></div><div>${sentence}</div></div></div>`).join('')}</div>`).join('')}</div></div></div></div>`;
const capture = (body: string | null, extra: Record<string, unknown> = {}, number = NUMBER) => ({ url: JT_MY_LOOKUP, status: 200,
  trackingNumberSubmitted: number, headers: {}, body, ...extra });
function harness(rows: unknown[] = [capture(text('delivered.html'))], reason = 'jt-my-reply', page: Record<string, unknown> = {}) {
  const fetcher = vi.fn<typeof fetch>().mockImplementation(async () => new Response(JSON.stringify({ url: jtMyPageUrl(NUMBER), html: '', statusCode: 200,
    tier: 3, cookies: [], capturedResponses: rows, timings: [{ reason }], ...page }), { headers: { 'content-type': 'application/json' } }));
  const environment = { fetcher, recorder: NOOP_RECORDER, env: {}, browserExecutablePath: null, trawl: new TrawlClient('https://trawl.invalid') };
  return { fetcher, environment, tracker: new JAndTMyTracker(environment) };
}

describe('J&T Express Malaysia numbers', () => {
  it('takes twelve and fifteen digits, and other letters and digits a reader names it for', () => {
    expect(normalizeJtMyNumber(' 6322 0682 7468 ')).toBe(NUMBER);
    expect(normalizeJtMyNumber('jt0000017')).toBe('JT0000017');
    for (const other of ['', '6322068', 'ABCDEFGHIJ', '1'.repeat(31), '6322/0682']) {
      expect(() => normalizeJtMyNumber(other), other).toThrow('J&T Express Malaysia waybills are letters and digits');
    }
  });

  it('is offered for fifteen digits from 680 and twelve from 63, never as the only carrier', () => {
    for (const number of [NUMBER, WANTED]) expect(detectCarrierMatch(number)).toMatchObject({ carrier: 'unknown', confidence: 'low' });
    for (const number of [NUMBER, WANTED]) expect(detectCarrierMatch(number).candidates).toContain('j-and-t-my');
    for (const number of ['681999999999997', '68099999999999', '6809999999999970', '642206827468']) {
      expect(detectCarrierMatch(number).candidates ?? [], number).not.toContain('j-and-t-my');
    }
  });

  it('opens the tracker with the waybill in its address, and reads the links J&T writes', () => {
    expect(CARRIERS['j-and-t-my'].trackingUrl!(NUMBER)).toBe(jtMyPageUrl(NUMBER));
    for (const link of [jtMyPageUrl(NUMBER), `https://www.jtexpress.my/track.php?awbs=${NUMBER}`]) {
      expect(parseTrackingInput(link), link).toMatchObject({ trackingNumber: NUMBER, carrier: 'j-and-t-my', confidence: 'high', source: 'link' });
    }
  });
});

describe('J&T Express Malaysia replies', () => {
  it('reads the scans newest first with their sites on Malaysia’s clock, and the courier of the round', () => {
    const map = { stage_source: 'carrier_map', time_zone: 'Asia/Kuala_Lumpur', time_zone_basis: 'carrier' }, gateway = 'Transit Center SHAHALAM GATEWAY', depot = 'Drop Point PCP TMN ORKID 2 475', origin = 'Drop Point KUL4584';
    expect(parseJtMy(text('delivered.html'), NUMBER)).toEqual({
      status: 'delivered', current_stage: 'delivered', current_stage_source: 'carrier_map', last_status_text: 'Package is received by customer',
      last_update: '2026-11-13T09:31:00+08:00', last_update_local: '2026-11-13T09:31:00', expected_delivery: null, courier_name: 'SYNTHETIC COURIER', timezone: 'Asia/Kuala_Lumpur',
      events: [
        { time: '2026-11-13T09:31:00+08:00', local_time: '2026-11-13T09:31:00', description: 'Package is received by customer', location: depot, stage: 'delivered', ...map },
        { time: '2026-11-13T08:28:00+08:00', local_time: '2026-11-13T08:28:00', description: 'The package is out for delivery', location: depot, stage: 'out_for_delivery', ...map },
        { time: '2026-11-13T04:11:00+08:00', local_time: '2026-11-13T04:11:00', description: `Package is arrived to ${depot}`, location: depot, stage: 'in_transit', ...map },
        { time: '2026-11-13T02:31:00+08:00', local_time: '2026-11-13T02:31:00', description: `Package is departing from ${gateway}`, location: gateway, stage: 'in_transit', ...map },
        { time: '2026-11-13T02:11:00+08:00', local_time: '2026-11-13T02:11:00', description: `Package is arrived to ${gateway}`, location: gateway, stage: 'in_transit', ...map },
        { time: '2026-11-13T00:17:00+08:00', local_time: '2026-11-13T00:17:00', description: `Package is arrived to ${gateway}`, location: gateway, stage: 'in_transit', ...map },
        { time: '2026-11-12T19:11:00+08:00', local_time: '2026-11-12T19:11:00', description: `Package is departing from ${origin}`, location: origin, stage: 'in_transit', ...map },
        { time: '2026-11-12T16:21:00+08:00', local_time: '2026-11-12T16:21:00', description: 'Package is received by J&T', location: origin, stage: 'accepted', ...map },
      ],
    });
  });

  it('keeps a scan at Penang’s gateway in Malaysia, on its clock', () => {
    const gateway = 'Transit Center PEN GATEWAY';
    const dated = dateLocalClocks('j-and-t-my', parseJtMy(reply([['2026-03-06, Friday', [
      ['01:10 PM', 'Arrival', '(Drop Point PEN001)', 'Package is arrived to 【Drop Point PEN001】'],
      ['06:05 AM', 'Arrival | GW', `(${gateway})`, `Package is arrived to 【${gateway}】`]]]]), WANTED));
    expect(dated.events!.map((event) => event.time)).toEqual(['2026-03-06T13:10:00+08:00', '2026-03-06T06:05:00+08:00']);
    expect(placesForEvents(dated.events!.map((event) => event.location), { carriers: ['j-and-t-my'] })).toMatchObject([null, { country: 'MY', name: 'Penang' }]);
    expect(placesForEvents(['Transit Center SHAHALAM GATEWAY'], { carriers: ['j-and-t-my'] })).toMatchObject([{ country: 'MY', name: 'Shah Alam' }]);
  });

  it('keeps one of a gateway’s repeated scans, and a phone only when it is whole', () => {
    const arrival: Scan = ['08:31 PM', 'Arrival | GW', '(Transit Center SYNTHETIC GATEWAY)', 'Package is arrived to 【Transit Center SYNTHETIC GATEWAY】'];
    const round = (phone: string): Scan => ['12:05 PM', 'Delivery Scan', '(Drop Point SYN001)', `The package is out for delivery by 【Synthetic Person : ${phone}】`];
    const masked = parseJtMy(reply([['2026-03-06, Friday', [round('******0017')]], ['2026-03-05, Thursday', [arrival, arrival]]]), WANTED);
    expect(masked.events).toHaveLength(2);
    expect(masked).toMatchObject({ status: 'out_for_delivery', last_update_local: '2026-03-06T12:05:00', courier_name: 'Synthetic Person' });
    expect(masked.courier_phone).toBeUndefined();
    expect(JSON.stringify(masked)).not.toContain('*');
    expect(viewerText(masked)).not.toContain('Synthetic Person');
    expect(parseJtMy(reply([['2026-03-06, Friday', [round('0100000017')]]]), WANTED)).toMatchObject({ courier_name: 'Synthetic Person', courier_phone: '0100000017' });
  });

  it('stages a scan by its label when its sentence is new, and leaves one nobody knows without a stage', () => {
    const known = parseJtMy(reply([['2026-03-06, Friday', [['01:00 PM', 'Parcel Signed', '', 'Synthetic sentence']]]]), WANTED);
    expect(known).toMatchObject({ current_stage: 'delivered', last_status_text: 'Synthetic sentence' });
    expect(known.events![0]!.location).toBeUndefined();
    const unknown = parseJtMy(reply([['2026-03-06, Friday', [['01:00 PM', 'Synthetic label', '', ''], ['12:00 AM', 'Departure', '', 'Synthetic sentence']]]]), WANTED);
    expect(unknown).toMatchObject({ current_stage: 'in_transit', last_status_text: 'Synthetic label' });
    expect(unknown.events!.map((event) => [event.local_time, event.stage])).toEqual([['2026-03-06T13:00:00', undefined], ['2026-03-06T00:00:00', 'in_transit']]);
  });

  it('keeps an unknown waybill, a waybill without scans, another waybill and a broken page apart', () => {
    const kind = (html: string, number = WANTED) => { try { parseJtMy(html, number); } catch (error) { return error; } return null; };
    expect(kind(text('not-found.html'))).toMatchObject({ kind: 'not_found' });
    expect(kind(reply([]))).toMatchObject({ kind: 'indeterminate', reason: 'listed' });
    expect(kind(text('delivered.html'))).toMatchObject({ kind: 'schema' });
    expect(kind('<div class="alert">Synthetic outage</div>')).toMatchObject({ kind: 'schema' });
    expect(kind(reply([['2026-02-30, Monday', [['01:00 PM', 'Departure', '', '']]]]))).toMatchObject({ kind: 'schema' });
    expect(kind(reply([['2026-03-06, Friday', [['13:00 PM', 'Departure', '', '']]]]))).toMatchObject({ kind: 'schema' });
    expect(kind(reply([['2026-03-06, Friday', [['01:00 PM', '', '', '']]]]))).toMatchObject({ kind: 'schema' });
  });

  it.each(statuses.entries)('maps $wording', (entry) => {
    expect(statusMap.stage(null, entry.wording)).toBe(entry.stage);
  });

  it('maps the sentences as results and other trackers show them', () => {
    expect(statusMap.stage(null, 'Package is arrived to Drop Point SYN001')).toBe('in_transit');
    expect(statusMap.stage(null, 'The package is out for delivery by 【Synthetic Person : ******0017】')).toBe('out_for_delivery');
    expect(statusMap.stage(null, 'Synthetic sentence')).toBeUndefined();
    // A hold's reason decides its stage.
    expect(statusMap.stage(null, 'Package is being hold,reason is Bungkusan Salah Diagih')).toBe('in_transit');
    expect(statusMap.stage(null, 'Package is being hold,reason is Synthetic')).toBeUndefined();
  });
});

describe('J&T Express Malaysia lookups', () => {
  it('asks the browser service for the waybill’s page and its bound lookup', async () => {
    const h = harness();
    await expect(h.tracker.fetch('6322 0682 7468')).resolves.toMatchObject({ current_stage: 'delivered' });
    expect(h.fetcher).toHaveBeenCalledTimes(1);
    expect(JSON.parse(String(h.fetcher.mock.calls[0]?.[1]?.body))).toMatchObject({ url: jtMyPageUrl(NUMBER), skipHttp: true, maxTier: 3, captureResponses: [JT_MY_LOOKUP] });
    expect(adapter(h.environment)).toMatchObject({ id: 'j-and-t-my', steps: ['trawl'], recordsSteps: true });
    expect(adapter(h.environment).recognize).toBeUndefined();
    await expect(h.tracker.fetch(NUMBER, { budgetMs: 1000 })).rejects.toMatchObject({ kind: 'budget' });
    await expect(h.tracker.fetch('63-')).rejects.toMatchObject({ kind: 'invalid_input' });
  });

  it('confirms a waybill by its dated scans, and says a missing one is unknown', async () => {
    const known = harness([capture(text('delivered.html'))]);
    await expect(adapter(known.environment).recognizeWithBrowser!(NUMBER, { budgetMs: 20_000 })).resolves.toMatchObject({ known: true, finished: true, result: { status: 'delivered' } });
    const missing = harness([capture(text('not-found.html'))]);
    await expect(adapter(missing.environment).recognizeWithBrowser!(NUMBER, { budgetMs: 20_000 })).resolves.toEqual({ known: false, lastActivityAt: null });
    await expect(adapter(missing.environment).recognizeWithBrowser!('63-')).resolves.toEqual({ known: false, lastActivityAt: null });
    expect(missing.fetcher).toHaveBeenCalledTimes(1);
  });

  it('starts over once when no picture showed its gap', async () => {
    const h = harness([], 'jt-my-ambiguous_image');
    await expect(h.tracker.fetch(NUMBER)).rejects.toMatchObject({ kind: 'challenge', reason: 'ambiguous_image' });
    expect(h.fetcher).toHaveBeenCalledTimes(2);
    const short = harness([], 'jt-my-ambiguous_image');
    await expect(short.tracker.fetch(NUMBER, { budgetMs: 20_000 })).rejects.toMatchObject({ kind: 'challenge' });
    expect(short.fetcher).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['an unknown waybill', [capture(text('not-found.html'))], 'jt-my-reply', { kind: 'not_found' }],
    ['a refused ticket', [capture('', { status: 422 })], 'jt-my-reply', { kind: 'challenge' }],
    ['a refused address', [capture('', { status: 403 })], 'jt-my-reply', { kind: 'challenge' }],
    ['a challenge page', [capture(null, { error: 'challenge-html' })], 'jt-my-reply', { kind: 'challenge' }],
    ['a rate limit', [capture('', { status: 429, headers: { 'retry-after': '60' } })], 'jt-my-reply', { kind: 'rate_limited', retryAfterMs: 60_000 }],
    ['a server error', [capture('', { status: 502 })], 'jt-my-reply', { status: 502 }],
    ['a cut reply', [capture(null, { truncated: true })], 'jt-my-reply', { kind: 'transport' }],
    ['another waybill’s request', [capture(text('delivered.html'), {}, WANTED)], 'jt-my-reply', { kind: 'schema' }],
    ['an unsolved puzzle', [], 'jt-my-verification_unfinished', { kind: 'challenge', reason: 'verification_unfinished' }],
    ['a lookup the page never made', [], 'jt-my-capture_missing', { kind: 'transport' }],
  ])('keeps %s apart', async (_name, rows, reason, error) => {
    await expect(harness(rows, reason).tracker.fetch(NUMBER)).rejects.toMatchObject(error);
  });

  it('reads the page’s own refusals, and needs the browser service', async () => {
    await expect(harness([], 'jt-my-verification_unfinished', { statusCode: 403 }).tracker.fetch(NUMBER)).rejects.toMatchObject({ kind: 'challenge' });
    await expect(harness([], 'jt-my-verification_unfinished', { statusCode: 429 }).tracker.fetch(NUMBER)).rejects.toMatchObject({ kind: 'rate_limited' });
    await expect(harness([], 'jt-my-verification_unfinished', { statusCode: 503 }).tracker.fetch(NUMBER)).rejects.toMatchObject({ status: 503 });
    await expect(harness([], '', { url: 'https://www.jtexpress.my/' }).tracker.fetch(NUMBER)).rejects.toMatchObject({ kind: 'schema' });
    await expect(new JAndTMyTracker({ env: {}, browserExecutablePath: null, recorder: NOOP_RECORDER, trawl: null }).fetch(NUMBER)).rejects.toMatchObject({ kind: 'challenge' });
  });
});
