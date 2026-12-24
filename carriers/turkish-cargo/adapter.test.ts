import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { statusMapAnswer } from '../../core/catalog/statusMaps.js';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { TrawlClient } from '../../core/transport/trawl.js';
import { adapter } from './adapter.js';
import { API, normalizeTurkishCargoNumber, parseTurkishCargo, turkishCargoPageUrl } from './parser.js';

const text = (name: string): string => readFileSync(new URL(`./fixtures/${name}.json`, import.meta.url), 'utf8');
const fixture = (name: string): unknown => JSON.parse(text(name));
const delivered = '23536022254';
const notified = '23538214105';
const booked = '23512345686';
const json = (body: string, status = 200) => new Response(body, { status, headers: { 'Content-Type': 'application/json' } });
const tracker = (fetcher: typeof fetch, extra: Partial<Parameters<typeof adapter>[0]> = {}) =>
  adapter({ fetcher, recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null, ...extra });

describe('Turkish Cargo air waybills', () => {
  it('takes the 235 prefix with or without separators, or the serial alone, and checks the last digit', () => {
    expect(normalizeTurkishCargoNumber('235-36022254')).toBe(delivered);
    expect(normalizeTurkishCargoNumber('235 3602 2254')).toBe(delivered);
    expect(normalizeTurkishCargoNumber(delivered)).toBe(delivered);
    expect(normalizeTurkishCargoNumber('36022254')).toBe(delivered);
    for (const wrong of ['235-36022255', '020-36022254', '2353602225', '235360222540']) {
      expect(() => normalizeTurkishCargoNumber(wrong)).toThrow(expect.objectContaining({ kind: 'invalid_input' }));
    }
    expect(turkishCargoPageUrl(delivered)).toBe('https://www.turkishcargo.com/en/cargo-tracking?awbPrefix=235&awbNumber=36022254');
  });

  it("posts the page's own search for the waybill with a browser's User-Agent", async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValueOnce(json(text('delivered')));
    const result = await tracker(fetcher).track({ number: '235-36022254' });
    expect(fetcher).toHaveBeenCalledTimes(1);
    const [url, init] = fetcher.mock.calls[0]!;
    expect(String(url)).toBe(API);
    expect(init?.method).toBe('POST');
    expect(JSON.parse(String(init?.body))).toEqual({ trackingFilters: [{ shipmentPrefix: '235', masterDocumentNumber: '36022254' }] });
    const headers = new Headers(init?.headers);
    expect(headers.get('user-agent')).toMatch(/^Mozilla\/5\.0 \(Macintosh;.*Chrome\//);
    expect(headers.get('origin')).toBe('https://www.turkishcargo.com');
    expect(result).toMatchObject({ status: 'delivered', current_stage: 'delivered', provider_code: 'DLV', last_status_text: 'Shipment Delivered',
      last_update: '2025-12-11T20:11:00+01:00', last_update_local: '2025-12-11T20:11:00', weight_kg: 380, destination_country: 'AT' });
  });

  it('dates each movement on its station airport and keeps its wall clock, newest first', () => {
    const { events = [], planned_events } = parseTurkishCargo(fixture('delivered'), delivered);
    expect(events.map(event => event.provider_code)).toEqual(['DLV', 'NFD', 'RCF', 'ARR', 'DEP', 'RCF', 'RCS']);
    expect(events.at(-1)).toEqual({ local_time: '2025-12-07T22:59:31', time: '2025-12-07T22:59:31+05:30', time_zone: 'Asia/Kolkata',
      time_zone_basis: 'place', description: 'Shipment Accepted', provider_code: 'RCS', location: 'AMD', stage: 'accepted', stage_source: 'carrier_map' });
    expect(events[4]).toMatchObject({ description: 'Shipment Departed, flight TK1887', location: 'IST', time: '2025-12-11T17:05:00+03:00', stage: 'in_transit' });
    expect(events[5]).toMatchObject({ description: 'Shipment Received From Flight, flight SH0722', location: 'DWC', time_zone: 'Asia/Dubai' });
    // The bookings say nothing once the goods move, and a delivered waybill plans nothing.
    expect(events.some(event => event.provider_code === 'BKD')).toBe(false);
    expect(planned_events).toBeUndefined();
  });

  it('leaves the goods for collection at the destination after the notice', () => {
    expect(parseTurkishCargo(fixture('notified'), notified)).toMatchObject({
      status: 'out_for_delivery', current_stage: 'ready_for_pickup', provider_code: 'NFD', last_update: '2023-11-18T15:43:00-08:00',
      events: expect.arrayContaining([expect.objectContaining({ provider_code: 'DEP', location: 'VKO', time_zone: 'Europe/Moscow' })]),
    });
  });

  it('files a notice or delivery away from the destination in transit', () => {
    const data = fixture('delivered') as { result: { shipmentTrackings: Array<{ destinationCode: string }> } };
    data.result.shipmentTrackings[0]!.destinationCode = 'BUD';
    const { events = [], current_stage } = parseTurkishCargo(data, delivered);
    expect(events.slice(0, 2).map(event => event.stage)).toEqual(['in_transit', 'in_transit']);
    expect(current_stage).toBe('in_transit');
  });

  it('keeps a booking that nothing followed yet, on the carrier\'s Istanbul clock, with its flights planned', () => {
    expect(parseTurkishCargo(fixture('booked'), booked)).toEqual({
      status: 'pending', current_stage: 'registered', current_stage_source: 'carrier_map', last_status_text: 'Shipment Booked', provider_code: 'BKD',
      last_update: '2026-03-12T09:14:27+03:00', last_update_local: '2026-03-12T09:14:27', weight_kg: 61, destination_country: 'KE',
      events: [{ local_time: '2026-03-12T09:14:27', time: '2026-03-12T09:14:27+03:00', time_zone: 'Europe/Istanbul', time_zone_basis: 'carrier',
        description: 'Shipment Booked', provider_code: 'BKD', location: 'MAD', stage: 'registered', stage_source: 'carrier_map' }],
      planned_events: [
        { time: '2026-03-14T14:55:00+01:00', description: 'Departure, flight TK1858', location: 'MAD', stage: 'in_transit' },
        { time: '2026-03-14T20:40:00+03:00', description: 'Arrival, flight TK1858', location: 'IST', stage: 'in_transit' },
        { time: '2026-03-15T01:25:00+03:00', description: 'Departure, flight TK0607', location: 'IST', stage: 'in_transit' },
        { time: '2026-03-15T06:10:00+03:00', description: 'Arrival, flight TK0607', location: 'NBO', stage: 'in_transit' },
      ],
    });
  });

  it('plans only the flights the history has not shown flown', () => {
    const data = fixture('booked') as { result: { shipmentTrackings: Array<{ trackingHistoryDetails: unknown[] }> } };
    data.result.shipmentTrackings[0]!.trackingHistoryDetails.push(
      { actualDatetime: '14-Mar-2026 09:40:00', description: 'Shipment Accepted', flightNo: '', station: 'MAD', status: 'RCS' },
      { actualDatetime: '14-Mar-2026 15:02:00', description: 'Shipment Departed', flightNo: 'TK1858', station: 'MAD', status: 'DEP' },
    );
    const result = parseTurkishCargo(data, booked);
    expect(result.events?.map(event => event.provider_code)).toEqual(['DEP', 'RCS']);
    expect(result.planned_events?.map(step => step.description)).toEqual(['Arrival, flight TK1858', 'Departure, flight TK0607', 'Arrival, flight TK0607']);
  });

  it('reads an empty shipment list as not found and a listed waybill without rows as listed', async () => {
    await expect(tracker(vi.fn<typeof fetch>().mockResolvedValueOnce(json(text('not-found')))).track({ number: '23567264584' }))
      .rejects.toMatchObject({ kind: 'not_found' });
    expect(() => parseTurkishCargo(fixture('listed'), '23570680105')).toThrow(expect.objectContaining({ name: 'NoHistoryError', kind: 'indeterminate', reason: 'listed' }));
  });

  it('recognizes a waybill from the tracking request alone, never the browser service', async () => {
    const known = vi.fn<typeof fetch>().mockResolvedValueOnce(json(text('delivered')));
    await expect(tracker(known).recognize!(delivered, { budgetMs: 10_000 })).resolves.toMatchObject({ known: true });
    expect(known).toHaveBeenCalledTimes(1);
    await expect(tracker(vi.fn<typeof fetch>().mockResolvedValueOnce(json(text('not-found')))).recognize!('23567264584'))
      .resolves.toEqual({ known: false });
    // A prefix 235 whose serial fails the check digit is no waybill: nothing is asked.
    const unasked = vi.fn<typeof fetch>();
    await expect(tracker(unasked).recognize!('23536022255')).resolves.toEqual({ known: false });
    expect(unasked).not.toHaveBeenCalled();
  });

  it('refuses an answer for another waybill', () => {
    expect(() => parseTurkishCargo(fixture('delivered'), '23538214105')).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
  });

  it("keeps PerimeterX's refusal a challenge, never a missing waybill", async () => {
    for (const reply of [json(text('blocked'), 403), json(text('blocked'), 200),
      new Response('<html><head><title>Access to this page has been denied</title></head></html>', { status: 403 })]) {
      await expect(tracker(vi.fn<typeof fetch>().mockResolvedValueOnce(reply)).track({ number: delivered }))
        .rejects.toMatchObject({ kind: 'challenge' });
    }
    await expect(tracker(vi.fn<typeof fetch>().mockResolvedValueOnce(json('{}', 429))).track({ number: delivered }))
      .rejects.toMatchObject({ kind: 'rate_limited' });
    await expect(tracker(vi.fn<typeof fetch>().mockResolvedValueOnce(json('{"status":"FAIL"}'))).track({ number: delivered }))
      .rejects.toMatchObject({ kind: 'schema' });
  });

  it('answers its codes, and the ones it leaves to the stage before them', () => {
    const answer = (providerCode: string, description: string) => statusMapAnswer({ carrier: 'turkish-cargo', providerCode, description });
    expect(answer('RCS', 'Shipment Accepted')).toEqual({ kind: 'mapped', stage: 'accepted' });
    expect(answer('BKD', 'Shipment Booked')).toEqual({ kind: 'mapped', stage: 'registered' });
    for (const code of ['MAN', 'DIS', 'NFD', 'DLV']) expect(answer(code, 'x')).toMatchObject({ kind: 'intentional_gap' });
  });
});

describe('Turkish Cargo through the browser service', () => {
  const PROXY = 'http://relay.internal:3128';
  const blocked = () => json(text('blocked'), 403);
  const capture = (body: string | null, status = 200, number = delivered) => ({ url: API, status, headers: { 'content-type': 'application/json' },
    body, truncated: false, base64Encoded: false, error: null, trackingNumberSubmitted: number });
  const scrape = (...replies: unknown[][]) => {
    const fetcher = vi.fn<typeof fetch>();
    for (const captures of replies) fetcher.mockResolvedValueOnce(json(JSON.stringify({ tier: 3, statusCode: 200, html: '', capturedResponses: captures })));
    return fetcher;
  };
  const sent = (fetcher: { mock: { calls: unknown[][] } }) => fetcher.mock.calls
    .map(call => JSON.parse(String((call[1] as RequestInit).body)) as { url: string; proxy?: string; captureResponses: string[] });
  const setup = (browser: typeof fetch, env: Record<string, string> = { TURKISH_CARGO_FALLBACK_PROXY_URL: ` ${PROXY} ` }) => {
    const records: unknown[] = [];
    const carrier = adapter({ env, fetcher: vi.fn<typeof fetch>(async () => blocked()), trawl: new TrawlClient('http://browser.test', browser),
      browserExecutablePath: null, recorder: { ...NOOP_RECORDER, step: event => { records.push(event); } } });
    return { carrier, records };
  };

  it('leaves the browser service out of recognition: a refusal stays a challenge for the caller', async () => {
    const browser = scrape([capture(text('delivered'))]);
    const { carrier, records } = setup(browser);
    await expect(carrier.recognize!(delivered, { budgetMs: 10_000 })).rejects.toMatchObject({ kind: 'challenge' });
    expect(browser).not.toHaveBeenCalled();
    expect(records).toMatchObject([{ step: 'direct', outcome: 'challenge' }]);
  });

  it("opens the page that searches the waybill after the host's address is refused, and reads its bound reply", async () => {
    const browser = scrape([capture(text('delivered'))]);
    const { carrier, records } = setup(browser, {});
    await expect(carrier.track({ number: delivered }, { budgetMs: 60_000 })).resolves.toMatchObject({ current_stage: 'delivered' });
    expect(sent(browser)).toMatchObject([{ url: turkishCargoPageUrl(delivered), captureResponses: [API] }]);
    expect(sent(browser)[0]).not.toHaveProperty('proxy');
    expect(records).toMatchObject([
      { step: 'direct', outcome: 'challenge' },
      { step: 'trawl', outcome: 'ok', networkRoute: 'default', networkAttempt: 'initial', historyAvailable: true },
    ]);
  });

  it('reads once more through the proxy only after the service\'s own read is refused', async () => {
    const browser = scrape([capture(null, 403)], [capture(text('delivered'))]);
    const { carrier, records } = setup(browser);
    await expect(carrier.track({ number: delivered }, { budgetMs: 60_000 })).resolves.toMatchObject({ current_stage: 'delivered' });
    expect(sent(browser).map(request => request.proxy)).toEqual([undefined, PROXY]);
    expect(records).toMatchObject([
      { step: 'direct', outcome: 'challenge' },
      { step: 'trawl', outcome: 'challenge', networkRoute: 'default', networkAttempt: 'initial', historyAvailable: false },
      { step: 'trawl', outcome: 'ok', networkRoute: 'residential', networkAttempt: 'retry', historyAvailable: true },
    ]);
  });

  it('keeps a missing waybill, a rate limit and a lost reply off the proxy', async () => {
    for (const [captures, kind] of [[[capture(text('not-found'))], 'not_found'], [[capture(null, 429)], 'rate_limited'], [[], 'transport']] as const) {
      const browser = scrape([...captures]);
      await expect(setup(browser).carrier.track({ number: delivered }, { budgetMs: 60_000 })).rejects.toMatchObject({ kind });
      expect(browser).toHaveBeenCalledTimes(1);
    }
  });

  it('refuses a reply the helper did not bind to the whole waybill', async () => {
    const browser = scrape([capture(text('delivered'), 200, notified)]);
    await expect(setup(browser, {}).carrier.track({ number: delivered }, { budgetMs: 60_000 })).rejects.toMatchObject({ kind: 'schema' });
  });

  it('rejects a mistyped proxy at setup without echoing it', () => {
    expect(() => tracker(vi.fn<typeof fetch>(), { env: { TURKISH_CARGO_FALLBACK_PROXY_URL: 'not a proxy secret' } })).toThrow();
    try { tracker(vi.fn<typeof fetch>(), { env: { TURKISH_CARGO_FALLBACK_PROXY_URL: 'not a proxy secret' } }); } catch (error) {
      expect(String(error)).not.toContain('secret');
    }
  });
});
