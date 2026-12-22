import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { statusMapAnswer } from '../../core/catalog/statusMaps.js';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { TrawlClient } from '../../core/transport/trawl.js';
import { createTracker } from '../../facade/index.js';
import { adapter, STALLION_ENDPOINT, stallionPageUrl, StallionTracker } from './adapter.js';
import { normalizeStallionNumber, parseStallionPage, STALLION_ANSWER, STALLION_MAX_BYTES } from './parser.js';
import { stallionScanStage, statusMap } from './status.js';
import statuses from './statuses.json' with { type: 'json' };

const INTELCOM = 'SE991231ZZ01';
const INTELCOM_CODE = '991231ZZ01';
const USPS_CODE = '991230ZZ02';
const USPS_NUMBER = '9400100000000000000017';
const SERVICE = 'https://trawl.invalid';
const page = (name: string) => readFileSync(new URL(`./fixtures/${name}.html`, import.meta.url), 'utf8');
const json = { 'content-type': 'application/json', 'content-encoding': 'gzip' };
/** The browser service's answer for the page: its own lookup's body comes compressed and stays unread. */
const answer = (name: string, number: string, status = 200, extra: Record<string, unknown> = {}, captures?: unknown[]) => new Response(JSON.stringify({
  url: stallionPageUrl(number), statusCode: 200, tier: 3, html: page(name), capturedResponses: captures ?? [
    { url: `${STALLION_ENDPOINT}/challenge`, status: 200, headers: json, body: '{"siteKey":"0x4SAMPLE"}' },
    { url: STALLION_ENDPOINT, status, headers: json, body: null, error: 'compressed gzip body was not read safely' }], ...extra,
}), { headers: { 'Content-Type': 'application/json' } });
const carrier = (fetcher: typeof fetch, trawl: TrawlClient | null = new TrawlClient(SERVICE)) =>
  adapter({ fetcher, recorder: NOOP_RECORDER, env: {}, trawl, browserExecutablePath: null });

describe('Stallion Express browser adapter', () => {
  it('opens the tracking page for the whole number once and reads the shipment it shows', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(answer('intelcom-delivered', INTELCOM));
    const recorder = { ...NOOP_RECORDER, step: vi.fn(), lookup: vi.fn() };
    await expect(new StallionTracker({ fetcher, recorder, trawl: new TrawlClient(SERVICE) }).fetch(' se 991231 zz01 '))
      .resolves.toMatchObject({ status: 'delivered' });
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(JSON.parse(String(fetcher.mock.calls[0]![1]!.body))).toMatchObject({ url: `https://stallion.ca/track/?tracking=${INTELCOM}`,
      skipHttp: true, maxTier: 3, contentWaitForSelector: STALLION_ANSWER, captureResponses: [STALLION_ENDPOINT] });
    expect(recorder.step).toHaveBeenCalledWith(expect.objectContaining({ carrier: 'stallion-express', step: 'trawl', outcome: 'ok' }));
    expect(recorder.lookup).toHaveBeenCalledTimes(1);
  });

  it('reads Intelcom’s scans back on Intelcom’s clock and keeps Stallion’s own, without the ship-to town', () => {
    const result = parseStallionPage(page('intelcom-delivered'), INTELCOM);
    expect(result).toMatchObject({ status: 'delivered', current_stage: 'delivered', current_stage_source: 'carrier_map',
      last_status_text: 'Delivered', last_update: '2026-03-12T17:41:05Z', delivered_at: '2026-03-12T17:41:05Z', expected_delivery: null,
      service_name: 'Intelcom Standard', delivery_carrier: 'intelcom', destination_country: 'CA' });
    expect(result.delivery_tracking_number).toBeUndefined();
    expect(result.events!.map((event) => [event.time, event.description, event.stage, event.location ?? null])).toEqual([
      ['2026-03-12T17:41:05Z', 'Delivered', 'delivered', 'Exampleton, ON, CA'],
      ['2026-03-12T17:40:05Z', 'Completed Unloading at Delivery Location', 'delivered', 'Exampleton, ON, CA'],
      ['2026-03-12T10:12:30Z', 'Loaded on Truck', 'out_for_delivery', 'Exampleton, ON, CA'],
      ['2026-03-12T06:05:52Z', 'Arrived at Terminal Location', 'in_transit', 'Sampleford, ON, Canada'],
      ['2026-03-11T23:50:11Z', 'In-transit from Hubton ON, CA', 'in_transit', 'Hubton ON, CA'],
      ['2026-03-11T19:15:40Z', 'Received from Prior Carrier', 'in_transit', 'Hubton, ON, Canada'],
      ['2026-03-11T02:20:44Z', 'Received at Hubton ON, CA', 'in_transit', 'Hubton ON, CA'],
      ['2026-03-10T22:02:17Z', 'In-transit from Dropville ON, CA', 'in_transit', 'Dropville ON, CA'],
      ['2026-03-10T19:31:09Z', 'Received at Dropville ON, CA', 'accepted', 'Dropville ON, CA'],
      ['2026-03-10T17:47:58Z', 'Tendered for Delivery', 'registered', null],
      ['2026-03-10T17:46:57Z', 'Label created', 'registered', null],
    ]);
    expect(result.events!.every((event) => event.stage_source === 'carrier_map')).toBe(true);
    expect(JSON.stringify(result)).not.toContain('track-your-package');
  });

  it('reads Intelcom’s winter scans five hours back', () => {
    const winter = page('intelcom-delivered').replace('2026-03-12T21:41:05.000Z', '2026-01-15T03:00:00.000Z');
    expect(parseStallionPage(winter, INTELCOM).events!.find((event) => event.description === 'Delivered')).toMatchObject({ time: '2026-01-14T22:00:00Z' });
  });

  it('names the partner and its number for a shipment code handed to USPS, and drops an undated announcement', () => {
    const result = parseStallionPage(page('usps-held'), USPS_CODE);
    expect(result).toMatchObject({ status: 'out_for_delivery', current_stage: 'ready_for_pickup', current_stage_source: 'wording:language',
      last_status_text: 'Held at Post Office, At Customer Request', last_update: '2026-07-03T18:12:40Z',
      service_name: 'USPS Ground Advantage', delivery_carrier: 'usps', delivery_tracking_number: USPS_NUMBER, destination_country: 'US' });
    expect(result.delivered_at).toBeUndefined();
    expect(result.events!.map((event) => [event.time, event.stage, event.location ?? null])).toEqual([
      ['2026-07-03T18:12:40Z', 'ready_for_pickup', 'SAMPLETOWN'],
      ['2026-07-03T12:30:15Z', 'out_for_delivery', 'SAMPLETOWN'],
      ['2026-07-02T20:44:03Z', 'in_transit', 'EXAMPLE CITY NJ DISTRIBUTION CENTER'],
      ['2026-07-01T13:02:27Z', 'in_transit', null],
      ['2026-06-30T15:21:09Z', 'in_transit', 'BORDERVILLE'],
      ['2026-06-30T03:00:00Z', 'in_transit', 'Coastville BC, CA'],
      ['2026-06-30T01:10:32Z', 'registered', 'BORDERVILLE'],
      ['2026-06-29T21:05:50Z', 'accepted', 'Coastville BC, CA'],
    ]);
    expect(JSON.stringify(result)).not.toContain('Sampletown, NJ');
  });

  it('reports the SE number Intelcom delivers under when asked by the shipment code', () => {
    expect(parseStallionPage(page('intelcom-delivered'), INTELCOM_CODE))
      .toMatchObject({ delivery_carrier: 'intelcom', delivery_tracking_number: INTELCOM });
  });

  it('names a partner from Stallion’s link to its tracker, unless Stallion names another one', () => {
    const LINK = `https://tools.usps.com/go/TrackConfirmAction?tLabels=${USPS_NUMBER}`;
    const held = page('usps-held');
    // Older shipments name no carrier, and their link still does.
    expect(parseStallionPage(held.replace(/<div[^>]*><dt[^>]*>Carrier<\/dt>.*?<\/div>/, ''), USPS_CODE).delivery_carrier).toBe('usps');
    for (const changed of [held.replace(LINK, `https://example.invalid/track/${USPS_NUMBER}`), held.replace('>USPS</dd>', '>PostNL</dd>'),
      held.replace(/<a href=[^>]*>(\d+) ↗<\/a>/, '$1')]) {
      const result = parseStallionPage(changed, USPS_CODE);
      expect(result.delivery_carrier).toBeUndefined();
      expect(result.delivery_tracking_number).toBe(USPS_NUMBER);
    }
  });

  it('keeps the last status of a shipment whose scans are gone, and leaves one without either inconclusive', () => {
    expect(parseStallionPage(page('status-only'), USPS_CODE)).toEqual({ status: 'delivered', current_stage: 'delivered', current_stage_source: 'carrier_map',
      last_status_text: 'Delivered', last_update: null, summary_only: true, expected_delivery: null, service_name: 'US Economy',
      delivery_carrier: 'usps', delivery_tracking_number: USPS_NUMBER, destination_country: 'US', events: [] });
    expect(parseStallionPage(page('status-only').replace('>Delivered<', '>Exception<'), USPS_CODE)).toMatchObject({ status: 'exception', summary_only: true });
    for (const status of ['', 'Sample wording']) {
      expect(() => parseStallionPage(page('status-only').replace('>Delivered<', `>${status}<`), USPS_CODE))
        .toThrow(expect.objectContaining({ kind: 'indeterminate', name: 'NoHistoryError' }));
    }
  });

  it('binds the page to Stallion’s own code, never to a partner number alone', () => {
    // An SE number that is not the label's own tracking number.
    expect(() => parseStallionPage(page('usps-held'), `SE${USPS_CODE}`)).toThrow(expect.objectContaining({ kind: 'schema' }));
    // A ten-character code that is another shipment's partner number.
    const partner = page('usps-held').replaceAll(USPS_NUMBER, '991229ZZ03');
    expect(() => parseStallionPage(partner, '991229ZZ03')).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    // Without a partner number the page shows Stallion's code, which links nowhere.
    const own = parseStallionPage(page('usps-held').replace(/<a href=[^>]*>\d+ ↗<\/a>/, USPS_CODE), USPS_CODE);
    expect(own.current_stage).toBe('ready_for_pickup');
    expect(own).not.toHaveProperty('delivery_tracking_number');
  });

  it('drops repeated scans, leaves unknown wording to the shared rules and rejects a changed page', () => {
    const html = page('intelcom-delivered');
    expect(parseStallionPage(html, INTELCOM).events).toHaveLength(11);
    expect(parseStallionPage(page('usps-held').replace('Held at Post Office, At Customer Request', 'Package acknowledged'), USPS_CODE).events![0])
      .toEqual({ time: '2026-07-03T18:12:40Z', description: 'Package acknowledged', location: 'SAMPLETOWN' });
    for (const changed of [html.replace('2026-03-12T14:12:30.000Z', '2026-03-12 14:12:30'), html.replace('tracking-result', 'shipment-result'),
      html.replace('>Tracking number</dt>', '>Numéro de suivi</dt>'), page('not-found')]) {
      expect(() => parseStallionPage(changed, INTELCOM)).toThrow(expect.objectContaining({ kind: 'schema' }));
    }
  });

  it('keeps an unknown number apart from a refused, throttled, failed or unfinished lookup', async () => {
    const lookup = (response: Response) => carrier(vi.fn<typeof fetch>().mockResolvedValue(response)).track({ number: INTELCOM });
    await expect(lookup(answer('not-found', INTELCOM, 404))).rejects.toMatchObject({ kind: 'not_found' });
    // Only the lookup's own JSON 404 with the page's wording says so.
    const plain = [{ url: STALLION_ENDPOINT, status: 404, headers: { 'content-type': 'text/html' }, body: null }];
    await expect(lookup(answer('not-found', INTELCOM, 404, {}, plain))).rejects.toMatchObject({ kind: 'transport' });
    await expect(lookup(answer('intelcom-delivered', INTELCOM, 404))).rejects.toMatchObject({ kind: 'schema' });
    await expect(lookup(answer('not-found', INTELCOM, 200))).rejects.toMatchObject({ kind: 'schema' });
    const throttled = [{ url: STALLION_ENDPOINT, status: 429, headers: { 'Retry-After': '30' }, body: null }];
    await expect(lookup(answer('not-found', INTELCOM, 429, {}, throttled))).rejects.toMatchObject({ kind: 'rate_limited', retryAfterMs: 30_000 });
    await expect(lookup(answer('not-found', INTELCOM, 403))).rejects.toMatchObject({ kind: 'challenge' });
    await expect(lookup(answer('not-found', INTELCOM, 502))).rejects.toMatchObject({ kind: 'indeterminate' });
    await expect(lookup(answer('not-found', INTELCOM, 200, {}, []))).rejects.toMatchObject({ kind: 'challenge' });
    await expect(lookup(answer('intelcom-delivered', INTELCOM, 200, { url: stallionPageUrl(USPS_CODE) }))).rejects.toMatchObject({ kind: 'transport' });
    await expect(lookup(answer('intelcom-delivered', INTELCOM, 200, { html: page('intelcom-delivered').padEnd(STALLION_MAX_BYTES + 1) }))).rejects.toMatchObject({ kind: 'schema' });
    // The last lookup of the page stands.
    const again = [{ url: STALLION_ENDPOINT, status: 403, headers: json, body: null }, { url: STALLION_ENDPOINT, status: 200, headers: json, body: null }];
    await expect(lookup(answer('intelcom-delivered', INTELCOM, 200, {}, again))).resolves.toMatchObject({ status: 'delivered' });
  });

  it('needs the browser service', async () => {
    const fetcher = vi.fn<typeof fetch>();
    await expect(carrier(fetcher, null).track({ number: INTELCOM })).rejects.toMatchObject({ kind: 'challenge' });
    expect(fetcher).not.toHaveBeenCalled();
  });

  it('recognizes a known shipment and the unknown-number answer in a browser, and asks nothing for a number Stallion does not issue', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValueOnce(answer('intelcom-delivered', INTELCOM)).mockResolvedValueOnce(answer('not-found', INTELCOM, 404));
    const recognize = carrier(fetcher).recognizeWithBrowser!;
    await expect(recognize(INTELCOM)).resolves.toMatchObject({ known: true, lastActivityAt: '2026-03-12T17:41:05.000Z' });
    await expect(recognize(INTELCOM)).resolves.toMatchObject({ known: false });
    await expect(recognize(USPS_NUMBER)).resolves.toMatchObject({ known: false });
    expect(fetcher).toHaveBeenCalledTimes(2);
  });

  it('rejects numbers Stallion does not issue and pre-aborted lookups without a request', async () => {
    const fetcher = vi.fn<typeof fetch>();
    for (const number of [USPS_NUMBER, '991331ZZ01', '991200ZZ01', '991231ZZ0', 'SE991231ZZ011', 'SX991231ZZ01', 'FSTE991231000000001']) {
      await expect(carrier(fetcher).track({ number })).rejects.toMatchObject({ kind: 'invalid_input' });
    }
    await expect(carrier(fetcher).track({ number: INTELCOM }, { signal: AbortSignal.abort(new Error('cancelled')) })).rejects.toThrow('cancelled');
    expect(fetcher).not.toHaveBeenCalled();
    expect(normalizeStallionNumber('se-991231-zz01')).toEqual({ number: INTELCOM, shipCode: INTELCOM_CODE });
    expect(normalizeStallionNumber('9912319999')).toEqual({ number: '9912319999', shipCode: '9912319999' });
  });

  it('ends a hanging read inside the caller’s budget', async () => {
    const fetcher = vi.fn<typeof fetch>((_input, init) => new Promise((_resolve, reject) => {
      const signal = init?.signal;
      signal?.addEventListener('abort', () => reject(signal.reason), { once: true });
    }));
    await expect(carrier(fetcher).track({ number: INTELCOM }, { budgetMs: 11_000.5, signal: AbortSignal.timeout(20) })).rejects.toThrow();
    // A busy runner can spend the budget before the request starts; a request that did start was aborted.
    expect(fetcher.mock.calls.every(([, init]) => init?.signal?.aborted)).toBe(true);
  });

  it('routes a shipment filed under Stallion Express to the adapter', async () => {
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async () => answer('intelcom-delivered', INTELCOM));
    const found = await createTracker({ fetcher, providers: [], env: {}, trawlUrl: SERVICE }).track({ number: INTELCOM, carrier: 'stallion-express' }, { budgetMs: 30_000 });
    expect(found).toMatchObject({ carrier: 'stallion-express', source: 'stallion-express', result: { current_stage: 'delivered' } });
  });
});

describe('Stallion Express status vocabulary', () => {
  it('records every wording the map knows with the stage it gives', () => {
    for (const entry of statuses.entries) {
      expect(stallionScanStage(entry.wording)).toBe(entry.stage);
      expect(statusMap.stage(null, entry.wording.toLowerCase())).toBe(entry.stage);
    }
    expect(statusMapAnswer({ carrier: 'stallion-express', description: 'Received at Sampleton ON, CA' })).toEqual({ kind: 'mapped', stage: 'accepted' });
    expect(statusMapAnswer({ carrier: 'stallion-express', description: 'Out for Delivery' })).toEqual({ kind: 'unknown' });
    expect(statusMap.stage('7', 'delivered')).toBeUndefined();
  });
});
