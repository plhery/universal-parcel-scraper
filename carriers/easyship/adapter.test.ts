import { describe, expect, it, vi } from 'vitest';
import { detectCarrierMatch, parseTrackingInput } from '../../core/detection/index.js';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { TrawlClient } from '../../core/transport/trawl.js';
import { adapter, EasyshipTracker } from './adapter.js';
import asendia from './fixtures/delivered-asendia.json' with { type: 'json' };
import usps from './fixtures/delivered-usps.json' with { type: 'json' };
import absent from './fixtures/not-found.json' with { type: 'json' };
import { EASYSHIP_API, easyshipTrackingUrl, normalizeEasyshipNumber, parseEasyship, parseEasyshipBody } from './parser.js';

const DOMESTIC = usps.easyship_shipment_id, INTERNATIONAL = asendia.easyship_shipment_id;
const SERVICE = 'https://trawl.invalid';
const API = EASYSHIP_API + DOMESTIC, PAGE = easyshipTrackingUrl(DOMESTIC);
const capture = (body: unknown = usps, extra: Record<string, unknown> = {}) => ({
  url: API, status: 200, body: typeof body === 'string' ? body : JSON.stringify(body), headers: { 'content-type': 'application/json' }, ...extra,
});
const response = (captures: unknown[] = [capture()], extra: Record<string, unknown> = {}) => new Response(JSON.stringify({
  url: PAGE, statusCode: 200, tier: 3, html: '<html>Rendered page</html>', capturedResponses: captures, ...extra,
}), { headers: { 'Content-Type': 'application/json' } });
const tracker = (fetcher: typeof fetch) => new EasyshipTracker({ fetcher, trawl: new TrawlClient(SERVICE), recorder: NOOP_RECORDER });

describe('Easyship browser tracking', () => {
  it('reads a domestic envelope handed to USPS on the wall clocks the page prints', () => {
    const result = parseEasyship(structuredClone(usps), DOMESTIC);
    expect(result).toMatchObject({ status: 'delivered', current_stage: 'delivered', last_status_text: 'Delivered',
      last_update: null, last_update_local: '2026-01-29T14:33:09', expected_delivery: null, service_name: 'FirstClassLetter',
      destination_country_name: 'United States', delivery_carrier: 'usps', delivery_tracking_number: usps.tracking_number });
    expect(result.events!.map(event => [event.local_time, event.stage, event.location])).toEqual([
      ['2026-01-29T14:33:09', 'delivered', 'ARLINGTON, TN'], ['2026-01-28T16:56:29', 'out_for_delivery', 'MEMPHIS, TN'],
      ['2026-01-28T11:37:31', 'out_for_delivery', 'MEMPHIS, TN'], ['2026-01-27T14:48:35', 'in_transit', 'MEMPHIS, TN'],
    ]);
    expect(result.events!.every(event => !event.time)).toBe(true);
  });

  it('reads an international parcel through USPS, Asendia and the destination post', () => {
    const result = parseEasyship(structuredClone(asendia), INTERNATIONAL);
    expect(result).toMatchObject({ status: 'delivered', current_stage: 'delivered', last_update_local: '2025-05-13T15:49:00',
      service_name: 'Asendia Fully Tracked', destination_country_name: 'Finland' });
    // eBay's own courier keeps the Easyship id: there is no number to hand off.
    expect(result.delivery_carrier).toBeUndefined();
    expect(result.events).toHaveLength(18);
    expect(result.events!.at(-1)).toMatchObject({ local_time: '2025-04-28T14:08:00', description: 'USPS in possession of item', location: 'ROCHESTER, NY' });
    expect(result.events!.find(event => event.description === 'Arrived at USPS Regional Facility')!.location).toBe('PHILADELPHIA PA DISTRIBUTION CENTER');
    // Scans at one minute keep Easyship's order.
    expect(result.events!.slice(4, 6).map(event => event.description)).toEqual(['In customs authorities', 'Customs retention or investigation']);
  });

  it('reads the expected day until the delivery', () => {
    const travelling = structuredClone(usps);
    travelling.checkpoints.shift();
    expect(parseEasyship(travelling, DOMESTIC)).toMatchObject({ current_stage: 'out_for_delivery', expected_delivery: '2026-01-30' });
    for (const expected_delivery_date of [null, '', '2026-02-30']) {
      expect(parseEasyship({ ...travelling, expected_delivery_date }, DOMESTIC).expected_delivery).toBeNull();
    }
  });

  it('reads an unknown id and a refused token apart', () => {
    expect(() => parseEasyship(absent, DOMESTIC)).toThrow(expect.objectContaining({ kind: 'not_found' }));
    expect(() => parseEasyship({ status: 'Something went wrong. Please refresh the page and try again' }, DOMESTIC))
      .toThrow(expect.objectContaining({ kind: 'challenge' }));
    expect(() => parseEasyship({ status: 'Unavailable' }, DOMESTIC)).toThrow(expect.objectContaining({ kind: 'schema' }));
    expect(() => parseEasyshipBody('<title>Just a moment...</title>', DOMESTIC)).toThrow(expect.objectContaining({ kind: 'challenge' }));
    expect(() => parseEasyshipBody('{broken', DOMESTIC)).toThrow(expect.objectContaining({ kind: 'schema' }));
  });

  it('binds the whole id and rejects malformed scans', () => {
    expect(() => parseEasyship(usps, INTERNATIONAL)).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    expect(() => parseEasyship({ ...usps, checkpoints: [] }, DOMESTIC)).toThrow(expect.objectContaining({ name: 'NoHistoryError' }));
    for (const row of [null, { ...usps.checkpoints[0], checkpoint_time: 'Jan 29, 2026' }, { ...usps.checkpoints[0], message: ' ' },
      { ...usps.checkpoints[0], checkpoint_time: '2026-02-30T14:33:09.000Z' }]) {
      expect(() => parseEasyship({ ...usps, checkpoints: [row] }, DOMESTIC)).toThrow(expect.objectContaining({ kind: 'schema' }));
    }
    expect(() => normalizeEasyshipNumber('ES12345678')).toThrow(expect.objectContaining({ kind: 'invalid_input' }));
  });

  it('opens one exact page and captures only its lookup through the supplied transport', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(response());
    await expect(tracker(fetcher).fetch(DOMESTIC.toLowerCase())).resolves.toMatchObject({ status: 'delivered' });
    expect(fetcher).toHaveBeenCalledTimes(1);
    const [url, init] = fetcher.mock.calls[0]!;
    expect(String(url)).toBe(SERVICE + '/scrape');
    expect(JSON.parse(String(init!.body))).toMatchObject({ url: PAGE, skipHttp: true, maxTier: 3, captureResponses: [API] });
  });

  it('keeps refusals, rate limits and missing replies apart from a missing shipment', async () => {
    const run = (captures: unknown[], extra?: Record<string, unknown>) => tracker(vi.fn<typeof fetch>().mockResolvedValue(response(captures, extra))).fetch(DOMESTIC);
    await expect(run([capture(absent, { status: 404 })])).rejects.toMatchObject({ kind: 'not_found' });
    await expect(run([capture(absent, { status: 404 }), capture({ status: 'Something went wrong. Please refresh the page and try again' }, { status: 404 })]))
      .rejects.toMatchObject({ kind: 'challenge' });
    await expect(run([capture('', { status: 403 })])).rejects.toMatchObject({ kind: 'challenge' });
    for (const error of ['challenge-html', 'recaptcha-refused']) {
      await expect(run([capture('', { error })])).rejects.toMatchObject({ kind: 'challenge' });
    }
    await expect(run([capture(null, { error: 'body-read' })])).rejects.toMatchObject({ kind: 'transport' });
    await expect(run([capture('', { status: 429, headers: { 'Retry-After': '30' } })])).rejects.toMatchObject({ kind: 'rate_limited' });
    await expect(run([capture('', { status: 500 })])).rejects.toMatchObject({ name: 'UpstreamHttpError', status: 500 });
    await expect(run([], { html: '<title>Just a moment...</title>' })).rejects.toMatchObject({ kind: 'challenge' });
    await expect(run([])).rejects.toMatchObject({ kind: 'transport' });
    await expect(run([capture(usps, { truncated: true })])).rejects.toMatchObject({ kind: 'transport' });
    await expect(run([capture()], { url: easyshipTrackingUrl(INTERNATIONAL) })).rejects.toMatchObject({ kind: 'transport' });
    await expect(new EasyshipTracker({}).fetch(DOMESTIC)).rejects.toMatchObject({ kind: 'challenge' });
  });

  it('names Easyship for eBay ESUS numbers and its tracking links', () => {
    for (const number of [DOMESTIC, INTERNATIONAL]) {
      expect(detectCarrierMatch(number)).toMatchObject({ carrier: 'easyship', confidence: 'high', candidates: ['easyship'] });
    }
    expect(parseTrackingInput(`https://www.trackmyshipment.co/shipment-tracking/${INTERNATIONAL}`)).toMatchObject({
      trackingNumber: INTERNATIONAL, carrier: 'easyship', source: 'link' });
    expect(adapter({ fetcher: fetch, trawl: null, recorder: NOOP_RECORDER, env: {}, browserExecutablePath: null })).toMatchObject({ id: 'easyship', steps: ['trawl'] });
  });
});
