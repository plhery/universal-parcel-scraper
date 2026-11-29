import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { recognitionAskedCarriers } from '../../core/catalog/recognition.js';
import { detectCarrierMatch, parseTrackingInput } from '../../core/detection/index.js';
import { normalizeStatusWording } from '../../core/status/statusMap.js';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { delayedFetcher } from '../../core/testing/hang.js';
import { fakeBudgetClock } from '../../testing/budgetClock.js';
import { createTracker } from '../../facade/index.js';
import { adapter, palletOnlineBooking, palletOnlineLookupUrl, palletOnlineOrderUrl, PalletOnlineTracker } from './adapter.js';
import numbers from './numbers.json' with { type: 'json' };
import { normalizePalletOnlineNumber, parsePalletOnline } from './parser.js';
import { palletOnlineStage, statusMap } from './status.js';
import statuses from './statuses.json' with { type: 'json' };

// The public sample in numbers.json, whose order page the fixture is, and its booking.
const ID = numbers.records.find((record) => record.context.assessment === 'confirmed')!.number;
const BOOKING = 'BOO-917942-684';
const DELIVERED = readFileSync(new URL('./fixtures/delivered.html', import.meta.url), 'utf8');

const page = (body: string, init: ResponseInit = {}) => new Response(body, { ...init, headers: { 'Content-Type': 'text/html; charset=UTF-8', ...init.headers } });
const redirect = (location: string, status = 302) => new Response(null, { status, headers: { Location: location } });
/** The tracker's redirect to the booking, then the order page. */
const answering = (order: () => Response = () => page(DELIVERED), first: () => Response = () => redirect(`/track-order-details?ref=${BOOKING}&src=ai`)) =>
  vi.fn<typeof fetch>().mockImplementationOnce(async () => first()).mockImplementationOnce(async () => order());
const carrier = (fetcher: typeof fetch) => adapter({ fetcher, recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });
const rows = (result: ReturnType<typeof parsePalletOnline>) => result.events!.map((event) => [event.local_time, event.description, event.stage ?? null, event.location ?? null]);
/** The delivered page as an order still on its way: the two Friday scans after the depot's are gone, and the rail stops at Out for delivery. */
const MOVING = DELIVERED
  .replace(/<div class="tr_lin tr_lin--now">[\s\S]*?<div class="tr_lin">[\s\S]*?(?=<div class="tr_lin">\s*<div><svg[^>]*><\/svg><\/div>\s*<div><strong>Out for Delivery)/, '')
  .replace('<h1>Delivered</h1>', '<h1>Out for delivery</h1>')
  .replace(/is-done("><span[^>]*><\/span><span class="pol_td_journey_label">Out for delivery)/, 'is-current$1')
  .replace(/<li class="pol_td_journey_step is-current" aria-current="step">(<span[^>]*><\/span><span class="pol_td_journey_label">Delivered)/, '<li class="pol_td_journey_step">$1');

describe('PalletOnline numbers', () => {
  it('takes an order ID as a letter and its digits, as typed', () => {
    expect(normalizePalletOnlineNumber(` ${ID.toLowerCase().slice(0, 5)} ${ID.slice(5)} `)).toBe(ID);
    for (const other of ['', ID.slice(1), `N${ID}`, 'N12345', 'N12345678901', `${ID}X`, '1'.repeat(65)]) {
      expect(() => normalizePalletOnlineNumber(other), other).toThrow(expect.objectContaining({ kind: 'invalid_input' }));
    }
  });

  it('leaves order IDs to the caller’s choice, and reads tracking page links', () => {
    // A letter and eight digits is DTDC's waybill shape, so neither detection nor recognition offers PalletOnline.
    expect(detectCarrierMatch(ID).carrier).not.toBe('palletonline');
    expect(recognitionAskedCarriers(ID)).not.toContain('palletonline');
    for (const link of [`https://palletonline.co.uk/track?tn=${ID}`, `https://www.palletonline.co.uk/track/?tn=${ID}`]) {
      expect(parseTrackingInput(link), link).toMatchObject({ trackingNumber: ID, carrier: 'palletonline', source: 'link' });
    }
  });
});

describe('PalletOnline tracking adapter', () => {
  it('asks the tracker for the order ID, then the order page it redirects to, and records the step', async () => {
    const fetcher = answering();
    const recorder = { ...NOOP_RECORDER, step: vi.fn(), lookup: vi.fn() };
    await expect(new PalletOnlineTracker({ fetcher, recorder, userAgent: 'SyntheticHost/1.0' }).fetch(` ${ID} `, { budgetMs: 1000.5 }))
      .resolves.toMatchObject({ current_stage: 'delivered' });
    expect(fetcher).toHaveBeenCalledTimes(2);
    const [[lookup, first], [order, second]] = fetcher.mock.calls as [[string, RequestInit], [string, RequestInit]];
    expect(String(lookup)).toBe(`https://palletonline.co.uk/track?tn=${ID}`);
    expect(palletOnlineLookupUrl(ID)).toBe(String(lookup));
    // The booking alone: the tracker's own marker is not needed.
    expect(String(order)).toBe(`https://palletonline.co.uk/track-order-details?ref=${BOOKING}`);
    expect(palletOnlineOrderUrl(BOOKING)).toBe(String(order));
    for (const init of [first, second]) {
      expect(init).toMatchObject({ method: 'GET', redirect: 'manual', signal: expect.any(AbortSignal), headers: { 'User-Agent': 'SyntheticHost/1.0' } });
      expect(new Headers(init.headers).has('cookie')).toBe(false);
    }
    expect(recorder.step).toHaveBeenCalledWith(expect.objectContaining({ carrier: 'palletonline', step: 'direct', outcome: 'ok' }));
  });

  it('reads the delivered public sample’s scans newest first as the page lists them, with its service and weight', () => {
    const result = parsePalletOnline(DELIVERED, ID);
    expect(result).toMatchObject({
      status: 'delivered', current_stage: 'delivered', current_stage_source: 'carrier_map', last_status_text: 'Delivery Complete',
      last_update: null, last_update_local: '2025-07-04T09:56:00', service_name: 'Premium', weight_kg: 100,
    });
    expect(result).not.toHaveProperty('summary_only');
    expect(result).not.toHaveProperty('receiver_address');
    expect(rows(result)).toEqual([
      // The shipment card's delivery town is the delivery's place.
      ['2025-07-04T09:56:00', 'Delivery Complete', 'delivered', 'Heybridge'],
      ['2025-07-04T09:51:00', 'Onsite for Delivery', 'out_for_delivery', null],
      ['2025-07-04T09:52:00', 'Out for Delivery', 'out_for_delivery', null],
      ['2025-07-04T09:45:00', 'Ready for Delivery', 'in_transit', null],
      ['2025-07-04T07:56:00', 'Arrived at Delivery Depot', 'in_transit', null],
      ['2025-07-04T09:28:00', 'Hub Process', 'in_transit', null],
      ['2025-07-04T04:31:00', 'Moving to Hub', 'in_transit', null],
      ['2025-07-03T21:26:00', 'Quality Control', 'in_transit', null],
      ['2025-07-03T16:24:00', 'Collected & Scanned', 'accepted', null],
      ['2025-07-03T11:17:00', 'Collection Scheduled', 'registered', null],
    ]);
    expect(result.events!.every((event) => event.time === undefined)).toBe(true);
  });

  it('reads an order on its way by its newest staged scan, without a delivery town', () => {
    const result = parsePalletOnline(MOVING, ID);
    expect(result).toMatchObject({ status: 'out_for_delivery', current_stage: 'out_for_delivery', last_status_text: 'Out for Delivery',
      last_update_local: '2025-07-04T09:52:00' });
    expect(rows(result)[0]).toEqual(['2025-07-04T09:52:00', 'Out for Delivery', 'out_for_delivery', null]);
    expect(result.events!.some((event) => event.location)).toBe(false);
  });

  it('settles a delivery from the headline, and reads an order without scans by its rail', () => {
    const unstaged = DELIVERED.replace('<strong>Delivery Complete</strong>', '<strong>Sample Note</strong>');
    expect(parsePalletOnline(unstaged, ID)).toMatchObject({ current_stage: 'delivered', last_status_text: 'Delivered' });
    const bare = MOVING.replace(/<div class="tr_list">[\s\S]*?<div class="up_next/, '<div class="tr_list"></div></div></div><div class="up_next');
    expect(parsePalletOnline(bare, ID)).toMatchObject({ status: 'out_for_delivery', current_stage: 'out_for_delivery', last_status_text: 'Out for delivery',
      summary_only: true, events: [] });
    const unknown = bare.replace(/ is-current" aria-current="step"| is-current"/, '"');
    expect(() => parsePalletOnline(unknown, ID)).toThrow(expect.objectContaining({ name: 'NoHistoryError' }));
  });

  it('reads the tracker’s redirect: an order page, an unknown ID, or neither', () => {
    expect(palletOnlineBooking(`/track-order-details?ref=${BOOKING}&src=ai`)).toBe(BOOKING);
    expect(palletOnlineBooking(`https://www.palletonline.co.uk/track-order-details?ref=${BOOKING}`)).toBe(BOOKING);
    expect(() => palletOnlineBooking('/track?errors=invalid_reference')).toThrow(expect.objectContaining({ kind: 'not_found' }));
    expect(() => palletOnlineBooking('/track?errors=too_many')).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    for (const other of [null, '/track-order-details', '/track-order-details?ref=SAMPLE', `https://example.com/track-order-details?ref=${BOOKING}`,
      `http://palletonline.co.uk/track-order-details?ref=${BOOKING}`, '/login']) {
      expect(() => palletOnlineBooking(other), String(other)).toThrow(expect.objectContaining({ name: 'SchemaError' }));
    }
  });

  it('keeps an unknown ID, a block page, an outage, another order and a changed page apart', async () => {
    const track = (fetcher: typeof fetch) => carrier(fetcher).track({ number: ID }, { budgetMs: 2000 });
    await expect(track(answering(undefined, () => redirect('/track?errors=invalid_reference', 303)))).rejects.toMatchObject({ kind: 'not_found' });
    const challenge = '<html><head><title>Just a moment...</title></head><body><script>window._cf_chl_opt={}</script></body></html>';
    await expect(track(answering(undefined, () => page(challenge)))).rejects.toMatchObject({ name: 'ChallengeError' });
    await expect(track(answering(undefined, () => page(challenge, { status: 404 })))).rejects.toMatchObject({ name: 'ChallengeError' });
    await expect(track(answering(() => page(challenge)))).rejects.toMatchObject({ name: 'ChallengeError' });
    await expect(track(answering(undefined, () => page('<html><body>Track your pallet</body></html>')))).rejects.toMatchObject({ name: 'SchemaError' });
    await expect(track(answering(() => page('', { status: 404 })))).rejects.toMatchObject({ name: 'TransportError' });
    await expect(track(answering(() => page(DELIVERED.replaceAll(ID, 'N10000001'))))).rejects.toMatchObject({ kind: 'indeterminate' });
    await expect(track(answering(() => page('<html><body><h1>Delivered</h1></body></html>')))).rejects.toMatchObject({ name: 'SchemaError' });
  });

  it('rejects scans it cannot date', () => {
    expect(() => parsePalletOnline(DELIVERED.replace('Friday 4 July 2025', 'Friday 31 June 2025'), ID)).toThrow(expect.objectContaining({ name: 'SchemaError' }));
    expect(() => parsePalletOnline(DELIVERED.replace('>9:56am<', '>13:56pm<'), ID)).toThrow(expect.objectContaining({ name: 'SchemaError' }));
    expect(() => parsePalletOnline(DELIVERED.replace('<strong>Hub Process</strong>', ''), ID)).toThrow(expect.objectContaining({ name: 'SchemaError' }));
  });

  it('rejects input that is not an order ID, and a lookup already aborted, without a request', async () => {
    const fetcher = vi.fn<typeof fetch>();
    await expect(carrier(fetcher).track({ number: '12345678' })).rejects.toMatchObject({ kind: 'invalid_input' });
    const aborted = AbortSignal.abort();
    await expect(carrier(fetcher).track({ number: ID }, { signal: aborted })).rejects.toThrow();
    expect(fetcher).not.toHaveBeenCalled();
  });

  it('tries a lookup that hangs once more, and ends inside the budget', async () => {
    fakeBudgetClock();
    const recovered = delayedFetcher([{ afterMs: Infinity },
      { afterMs: 20, reply: () => redirect(`/track-order-details?ref=${BOOKING}`) }, { afterMs: 30, reply: () => page(DELIVERED) }]);
    const answered = carrier(recovered.fetcher).track({ number: ID }, { budgetMs: 400 });
    await vi.advanceTimersByTimeAsync(250);
    await expect(answered).resolves.toMatchObject({ current_stage: 'delivered' });
    // Half of the budget, then both requests of the retry within the rest.
    expect(recovered.ended).toEqual([200, 220, 250]);
    const started = performance.now();
    const hanging = delayedFetcher([{ afterMs: 10, reply: () => redirect(`/track-order-details?ref=${BOOKING}`) }, { afterMs: Infinity }, { afterMs: Infinity }]);
    const spent = expect(carrier(hanging.fetcher).track({ number: ID }, { budgetMs: 120 })).rejects.toThrow();
    await vi.advanceTimersByTimeAsync(120);
    await spent;
    // The order page that hangs takes the rest of the first attempt's half; the retry's lookup takes the rest.
    expect(hanging.fetcher).toHaveBeenCalledTimes(3);
    expect(hanging.ended.map((at) => at - started)).toEqual([10, 60, 120]);
  });

  it('routes an order ID the caller names PalletOnline’s to the adapter', async () => {
    const fetcher = answering();
    const tracker = createTracker({ fetcher, providers: [], env: {} });
    await expect(tracker.track({ number: ID, carrier: 'palletonline' }, { budgetMs: 3000 }))
      .resolves.toMatchObject({ carrier: 'palletonline', source: 'palletonline', result: { current_stage: 'delivered' } });
    expect(fetcher.mock.calls.some(([url]) => String(url) === palletOnlineLookupUrl(ID))).toBe(true);
  });
});

describe('PalletOnline status vocabulary', () => {
  it('records every wording the map knows with the stage it gives', () => {
    for (const entry of statuses.entries as { wording: string; stage?: string }[]) {
      expect(statusMap.stage(null, normalizeStatusWording(entry.wording)), entry.wording).toBe(entry.stage);
      expect(palletOnlineStage(entry.wording), entry.wording).toEqual(entry.stage ? { stage: entry.stage, source: 'carrier_map' } : null);
    }
    expect(statusMap.gaps).toEqual([]);
    expect(palletOnlineStage('Sample Note')).toBeNull();
  });
});
