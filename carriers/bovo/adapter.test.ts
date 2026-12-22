import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { deliveryHandoff } from '../../core/catalog/handoff.js';
import { statusMapAnswer } from '../../core/catalog/statusMaps.js';
import { parseTrackingInput } from '../../core/detection/index.js';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { delayedFetcher } from '../../core/testing/hang.js';
import { fakeBudgetClock } from '../../testing/budgetClock.js';
import { createTracker } from '../../facade/index.js';
import { adapter, BOVO_PAGE, BovoTracker, bovoLookupUrl } from './adapter.js';
import { normalizeBovoNumber, parseBovo } from './parser.js';
import { bovoMappedStage, bovoStage, statusMap } from './status.js';
import statuses from './statuses.json' with { type: 'json' };

// The public samples whose replies the fixtures are (numbers.json), and the synthetic not-found fixture's number.
const HEPSIJET = '1508980929';
const ARAS = '1011542244';
const BIR_GUNDE = '2710121539';
const SYNTHETIC = 'BOVOSAMPLE';

const text = (name: string) => readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8');
const html = (body: string, init: ResponseInit = {}) => new Response(body, { ...init, headers: { 'Content-Type': 'text/html; charset=UTF-8', ...init.headers } });
const carrier = (fetcher: typeof fetch) => adapter({ fetcher, recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });
const replying = (response: () => Response) => vi.fn<typeof fetch>().mockImplementation(async () => response());
const CLOUDFLARE = '<html><head><title>Just a moment...</title></head><script>window._cf_chl_opt={}</script></html>';
const moves = (events: { local_time?: string; description?: string; stage?: string }[]) =>
  events.map((event) => [event.local_time, event.description, event.stage]);

describe('Bovo HTTP adapter', () => {
  it('opens the tracking page with the number in its address, as the form does', async () => {
    const fetcher = replying(() => html(text('delivered-hepsijet.html')));
    const recorder = { ...NOOP_RECORDER, step: vi.fn(), lookup: vi.fn() };
    await expect(new BovoTracker({ fetcher, recorder, userAgent: 'SyntheticHost/1.0' }).fetch(' 1508 980 929 ', { budgetMs: 1000.5 }))
      .resolves.toMatchObject({ status: 'delivered' });
    expect(fetcher).toHaveBeenCalledTimes(1);
    const [url, init] = fetcher.mock.calls[0] as [string, RequestInit];
    expect(url).toBe(`${BOVO_PAGE}?tracking_number=${HEPSIJET}`);
    expect(url).toBe(bovoLookupUrl(HEPSIJET));
    expect(init).toMatchObject({ method: 'GET', redirect: 'manual', signal: expect.any(AbortSignal), headers: { 'User-Agent': 'SyntheticHost/1.0' } });
    expect(recorder.step).toHaveBeenCalledWith(expect.objectContaining({ carrier: 'bovo', step: 'direct', outcome: 'ok' }));
    expect(recorder.lookup).toHaveBeenCalledTimes(1);
  });

  it('keeps the movements as wall clocks, newest first, with HepsiJet and its number from the partner link', () => {
    const result = parseBovo(text('delivered-hepsijet.html'), HEPSIJET);
    const delivered = 'Gönderiniz şu kişiye teslim edildi: "a***** b***** - c***** d***** (********"';
    expect(result).toEqual(expect.objectContaining({ status: 'delivered', current_stage: 'delivered', current_stage_source: 'carrier_map',
      last_status_text: delivered, last_update: null, last_update_local: '2025-08-20T10:28:00', expected_delivery: null,
      delivery_carrier: 'hepsijet', delivery_tracking_number: `BVO${HEPSIJET}` }));
    // Two movements of one minute keep the page's order.
    expect(moves(result.events!)).toEqual([
      ['2025-08-20T10:28:00', delivered, 'delivered'],
      ['2025-08-20T09:46:00', 'Gönderiniz kurye tarafından dağıtıma çıkarıldı.', 'out_for_delivery'],
      ['2025-08-18T20:55:00', 'Gönderiniz teslimat şubesine ulaşmak üzere hat aracına yüklendi.', 'in_transit'],
      ['2025-08-18T19:13:00', 'Gönderiniz transfer merkezinde sevk edilmeye hazırlandı.', 'in_transit'],
      ['2025-08-18T19:13:00', 'Gönderiniz transfer merkezine ulaştı.', 'in_transit'],
      ['2025-08-18T09:59:00', 'Gönderici firmadan teslim alındı.', 'accepted'],
    ]);
    expect(result.events!.every((event) => event.time === undefined && event.location === undefined && event.stage_source === 'carrier_map')).toBe(true);
    // The recipient and whoever took the parcel, masked as the page gives them; the sender is not read.
    expect(result).toMatchObject({ receiver_name: 'A***** B******', signed_by: 'a***** b***** - c***** d***** (********' });
    expect(JSON.stringify(result)).not.toMatch(/BEİJE/);
    expect(deliveryHandoff('bovo', HEPSIJET, result)).toEqual({ carrier: 'hepsijet', number: `BVO${HEPSIJET}`, basis: 'partner' });
  });

  it('reads a return to the shop, and names no partner from an Aras link that carries Bovo\'s own number', () => {
    const result = parseBovo(text('returned-aras.html'), ARAS);
    expect(result).toMatchObject({ status: 'exception', current_stage: 'returned', current_stage_source: 'carrier_map',
      last_status_text: 'Gönderiniz gönderici firmaya iade olarak teslim edildi', last_update_local: '2026-11-17T16:47:00' });
    expect(moves(result.events!)).toEqual([
      ['2026-11-17T16:47:00', 'Gönderiniz gönderici firmaya iade olarak teslim edildi', 'returned'],
      ['2026-11-15T17:04:00', 'Gönderiniz iade olarak teslim alındı.', 'exception'],
      ['2026-11-13T14:13:00', 'Gönderinizin iade süreci başladı', 'exception'],
      ['2026-11-12T07:41:00', 'Gönderiniz teslimat şubesine ulaşmak üzere hat aracına yüklendi.', 'in_transit'],
      ['2026-11-11T10:48:00', 'Gönderici firmadan teslim alındı.', 'accepted'],
    ]);
    expect(result).not.toHaveProperty('delivery_carrier');
    expect(result).not.toHaveProperty('delivery_tracking_number');
    expect(result).not.toHaveProperty('signed_by');
    expect(deliveryHandoff('bovo', ARAS, result)).toBeNull();
  });

  it('reads a delivery after a return began, with an empty taker, and Bir Günde Kargo\'s barcode from its link', () => {
    const result = parseBovo(text('delivered-bir-gunde.html'), BIR_GUNDE);
    expect(result).toMatchObject({ status: 'delivered', current_stage: 'delivered', last_status_text: 'Gönderiniz şu kişiye teslim edildi: ""',
      last_update_local: '2026-10-29T15:03:00', delivery_carrier: 'bir-gunde-kargo', delivery_tracking_number: 'KRC261027085854LSPCJ' });
    expect(result).not.toHaveProperty('signed_by');
    expect(result.events!.map((event) => event.stage)).toEqual(
      ['delivered', 'out_for_delivery', 'exception', 'in_transit', 'in_transit', 'in_transit', 'in_transit']);
    expect(deliveryHandoff('bovo', BIR_GUNDE, result)).toEqual({ carrier: 'bir-gunde-kargo', number: 'KRC261027085854LSPCJ', basis: 'partner' });
  });

  it('reads an archived page with only the collection and no partner link', () => {
    const result = parseBovo(text('picked-up.html'), HEPSIJET);
    expect(result).toEqual({ status: 'in_transit', current_stage: 'accepted', current_stage_source: 'carrier_map',
      last_status_text: 'Gönderici firmadan teslim alındı.', last_update: null, last_update_local: '2025-08-18T09:59:00', expected_delivery: null,
      receiver_name: 'A***** B******', events: [{ local_time: '2025-08-18T09:59:00', description: 'Gönderici firmadan teslim alındı.', stage: 'accepted', stage_source: 'carrier_map' }] });
  });

  it('puts the movements in clock order when the page does not, and keeps a repeated one once', () => {
    const body = text('returned-aras.html').replace('date: "17.11.2026", time: "16:47"', 'date: "10.11.2026", time: "16:47"')
      .replace('const movesData = [', 'const movesData = [\n { title: "G&ouml;nderinizin iade s&uuml;reci başladı", date: "13.11.2026", time: "14:13" },');
    const result = parseBovo(body, ARAS);
    expect(result.events!.map((event) => event.local_time)).toEqual(
      ['2026-11-15T17:04:00', '2026-11-13T14:13:00', '2026-11-12T07:41:00', '2026-11-11T10:48:00', '2026-11-10T16:47:00']);
    expect(result).toMatchObject({ current_stage: 'exception', last_status_text: 'Gönderiniz iade olarak teslim alındı.' });
  });

  it('leaves a title neither the map nor the shared rules know without a stage', () => {
    const body = text('picked-up.html').replace('G&ouml;nderici firmadan teslim alındı.', '&Ouml;rnek a&ccedil;ıklama');
    const result = parseBovo(body, HEPSIJET);
    expect(result).toMatchObject({ status: 'unknown', last_status_text: 'Örnek açıklama' });
    expect(result).not.toHaveProperty('current_stage');
    expect(result.events![0]).not.toHaveProperty('stage');
  });

  it('reads the tracker\'s notice under the number asked as not found', async () => {
    expect(() => parseBovo(text('not-found.html'), SYNTHETIC)).toThrow(expect.objectContaining({ kind: 'not_found' }));
    await expect(carrier(replying(() => html(text('not-found.html')))).track({ number: SYNTHETIC })).rejects.toMatchObject({ kind: 'not_found' });
    // Another notice is not the tracker's answer, and the notice under another number is not this one's.
    expect(() => parseBovo(text('not-found.html').replace('Böyle bir gönderi numarası bulunmamaktadır.', 'Sistem bakımda.'), SYNTHETIC))
      .toThrow(expect.objectContaining({ kind: 'schema' }));
    expect(() => parseBovo(text('not-found.html').replace(`>${SYNTHETIC}<`, '>BOVOOTHER<'), SYNTHETIC))
      .toThrow(expect.objectContaining({ kind: 'indeterminate' }));
  });

  it('keeps only a page whose header and script name the whole number asked', () => {
    const delivered = text('delivered-hepsijet.html');
    expect(() => parseBovo(delivered, ARAS))
      .toThrow(expect.objectContaining({ kind: 'indeterminate', message: 'Bovo answered for another shipment' }));
    expect(() => parseBovo(delivered.replace(`const orderId = "${HEPSIJET}"`, 'const orderId = "BOVOOTHER"'), HEPSIJET))
      .toThrow(expect.objectContaining({ kind: 'indeterminate', message: 'Bovo answered for another shipment' }));
    expect(() => parseBovo(delivered.replace(`<div class="c font-semibold">${HEPSIJET}</div>`, '<div class="c font-semibold"></div>'), HEPSIJET))
      .toThrow(expect.objectContaining({ kind: 'schema', message: 'Bovo did not name the shipment' }));
  });

  it('rejects a changed page', () => {
    const delivered = text('delivered-hepsijet.html');
    for (const [index, body] of [
      '',
      '<html><body><main>Sample maintenance page</main></body></html>',
      delivered.replace('Gönderi Numarası:', 'Takip No:'),
      delivered.replace('const movesData = [', 'const moves = ['),
      delivered.replace('const movesData = [', 'const movesData = [];\n    const movesData = ['),
      delivered.replace('{ title: "G&ouml;nderici firmadan', '{ name: "G&ouml;nderici firmadan'),
      delivered.replace('time: "09:59" }', 'time: "09:59", place: "Sample" }'),
      delivered.replace('date: "18.08.2025", time: "09:59"', 'date: "2025-08-18", time: "09:59"'),
      delivered.replace('date: "18.08.2025", time: "09:59"', 'date: "18.08.2025", time: "24:00"'),
      delivered.replace('date: "18.08.2025", time: "09:59"', 'date: "30.02.2025", time: "09:59"'),
      delivered.replace('{ title: "G&ouml;nderici firmadan teslim alındı."', '{ title: " "'),
      delivered.replace(/(const movesData = \[)(\s*\{[^}]*\},)/, (_all, head: string, row: string) => head + row.repeat(501)),
    ].entries()) {
      expect(() => parseBovo(body, HEPSIJET), String(index)).toThrow(expect.objectContaining({ kind: 'schema' }));
    }
  });

  it('has no history for a page that names the shipment without movements, and keeps its partner', () => {
    const empty = text('delivered-hepsijet.html').replace(/const movesData = \[[\s\S]*?\];/, 'const movesData = [\n           ];');
    expect(() => parseBovo(empty, HEPSIJET)).toThrow(expect.objectContaining({ kind: 'indeterminate', name: 'NoHistoryError', reason: 'listed',
      deliveryCarrier: 'hepsijet', deliveryTrackingNumber: `BVO${HEPSIJET}` }));
  });

  it('keeps a browser check, a refusal, maintenance, a moved route and a broken page apart from an unknown number', async () => {
    const lookup = (response: () => Response) => carrier(replying(response)).track({ number: HEPSIJET });
    await expect(lookup(() => html(CLOUDFLARE))).rejects.toMatchObject({ kind: 'challenge' });
    await expect(lookup(() => html(CLOUDFLARE, { status: 403 }))).rejects.toMatchObject({ kind: 'challenge', status: 403 });
    await expect(lookup(() => html('', { status: 403 }))).rejects.toMatchObject({ kind: 'challenge', status: 403 });
    await expect(lookup(() => html('', { status: 503, headers: { 'cf-mitigated': 'challenge' } }))).rejects.toMatchObject({ kind: 'challenge', status: 503 });
    await expect(lookup(() => html('', { status: 503 }))).rejects.toMatchObject({ kind: 'maintenance' });
    await expect(lookup(() => html('', { status: 404 }))).rejects.toMatchObject({ kind: 'transport', status: 404 });
    await expect(lookup(() => html('', { status: 302, headers: { Location: 'https://www.bovo.com.tr/' } })))
      .rejects.toMatchObject({ kind: 'transport', status: 302 });
    await expect(lookup(() => html('<html><body>Sample maintenance page</body></html>'))).rejects.toMatchObject({ kind: 'schema' });
    await expect(lookup(() => new Response('{}', { headers: { 'Content-Type': 'application/json' } }))).rejects.toMatchObject({ kind: 'schema' });
  });

  it.each([[429, 'rate_limited'], [500, 'indeterminate']] as const)('preserves HTTP %s as %s', async (status, kind) => {
    const fetcher = replying(() => new Response('', { status }));
    await expect(carrier(fetcher).track({ number: HEPSIJET })).rejects.toMatchObject({ kind });
  });

  it('refuses what the form does not take, or a cancelled lookup, without a request', async () => {
    const fetcher = vi.fn<typeof fetch>();
    for (const number of ['ABCD', 'BOVO_SAMPLE', 'X'.repeat(41), 'X'.repeat(65)]) {
      await expect(carrier(fetcher).track({ number })).rejects.toMatchObject({ kind: 'invalid_input' });
    }
    await expect(carrier(fetcher).track({ number: HEPSIJET }, { signal: AbortSignal.abort(new Error('cancelled')) })).rejects.toThrow('cancelled');
    expect(fetcher).not.toHaveBeenCalled();
    expect(normalizeBovoNumber(' 1508-980-929 ')).toBe(HEPSIJET);
    expect(normalizeBovoNumber('bovosample')).toBe(SYNTHETIC);
  });

  it('tries a read that hangs once more, inside the budget', async () => {
    fakeBudgetClock();
    const { fetcher, ended } = delayedFetcher([{ afterMs: Infinity }, { afterMs: Infinity }]);
    const spent = expect(carrier(fetcher).track({ number: HEPSIJET }, { budgetMs: 120 })).rejects.toThrow();
    await vi.advanceTimersByTimeAsync(120);
    await spent;
    expect(fetcher).toHaveBeenCalledTimes(2);
    // Half of the budget, then the retry until it ends.
    expect(ended).toEqual([60, 120]);
  });

  it('is never asked to recognize a number', () => {
    expect(carrier(vi.fn<typeof fetch>()).recognize).toBeUndefined();
  });

  it('routes a number filed under Bovo, or a link to its tracking page, to the adapter', async () => {
    const fetcher = replying(() => html(text('picked-up.html')));
    const tracker = createTracker({ fetcher, providers: [], env: {} });
    await expect(tracker.track({ number: HEPSIJET, carrier: 'bovo' }, { budgetMs: 3000 }))
      .resolves.toMatchObject({ carrier: 'bovo', source: 'bovo', result: { current_stage: 'accepted' } });
    expect(fetcher.mock.calls.some(([url]) => String(url) === bovoLookupUrl(HEPSIJET))).toBe(true);
    expect(parseTrackingInput(`https://panel.bovo.com.tr/kargo-takip?tracking_number=${HEPSIJET}&source=website`))
      .toMatchObject({ carrier: 'bovo', trackingNumber: HEPSIJET, source: 'link' });
  });
});

describe('Bovo status vocabulary', () => {
  it('records every title the map knows with the stage it gives', () => {
    for (const entry of statuses.entries as { wording: string; stage: string }[]) {
      expect(statusMapAnswer({ carrier: 'bovo', providerCode: null, description: entry.wording }), entry.wording)
        .toEqual({ kind: 'mapped', stage: entry.stage });
      expect(bovoStage(entry.wording), entry.wording).toEqual({ stage: entry.stage, source: 'carrier_map' });
    }
  });

  it('reads the delivery with whoever took the parcel, and leaves an unknown title to the shared rules', () => {
    expect(bovoStage('Gönderiniz şu kişiye teslim edildi: "a***** b*****"')).toEqual({ stage: 'delivered', source: 'carrier_map' });
    expect(statusMap.stage(null, 'gönderiniz şu kişiye teslim edildi: ""')).toBe('delivered');
    expect(statusMap.stage(null, 'örnek açıklama')).toBeUndefined();
    expect(bovoMappedStage('Gönderici firmadan teslim alındı.')).toBeUndefined();
    expect(bovoMappedStage('gönderici firmadan teslim alındı.')).toBe('accepted');
    expect(bovoStage('Örnek açıklama')).toBeNull();
    expect(statusMapAnswer({ carrier: 'bovo', providerCode: null, description: 'Örnek açıklama' })).toEqual({ kind: 'unknown' });
  });
});
