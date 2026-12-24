import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { viewerText } from '../../testing/viewerText.js';
import { adsLookup, adsPage, AdsTracker, normalizeAdsNumber, parseAdsReply } from './adapter.js';

const fixture = (name: string) => readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8');
const found = fixture('found.json');
const missing = fixture('not-found.json');
const WAYBILL = 'ADS2603010001';
const shipment = (history: unknown[], extra: Record<string, unknown> = {}) =>
  ({ waybillNumber: WAYBILL, currentStatus: 'In transit', history, ...extra });
const reply = (...shipments: unknown[]) => JSON.stringify({ ok: true, shipments });

describe('ADS International replies', () => {
  it('reads the history newest first, once each, and the consignee and destination in their fields', () => {
    const result = parseAdsReply(found, ` ${WAYBILL} `);
    expect(result.events!.map(({ local_time, description, location, stage }) => [local_time, description, location, stage])).toEqual([
      ['2026-03-06T15:42:00', 'Delivered', 'PENANG', 'delivered'],
      ['2026-03-06T08:10:00', 'Out for delivery', 'PENANG', 'out_for_delivery'],
      ['2026-03-04T21:30:00', 'Departed from origin facility', 'KUALA LUMPUR', 'in_transit'],
      // A row without a time keeps its date.
      ['2026-03-02', 'Shipment picked up', 'KUALA LUMPUR', expect.any(String)],
    ]);
    expect(result).toMatchObject({ status: 'delivered', current_stage: 'delivered', last_status_text: 'Delivered', last_update: null,
      last_update_local: '2026-03-06T15:42:00', expected_delivery: null, service_name: 'Domestic Express' });
    expect(result).not.toHaveProperty('canonical_tracking_number');
    expect(result).toMatchObject({ receiver_name: 'EXAMPLE COMPANY SDN BHD', receiver_address: 'PENANG' });
    expect(viewerText(result)).not.toMatch(/EXAMPLE/);
    // Dates can come year first or with a month name, and times with AM or PM.
    expect(parseAdsReply(reply(shipment([{ date: '2026-03-06', time: '3:42 PM', activity: 'Delivered' },
      { date: '5 Mar 2026', time: '12:05 am', activity: 'Arrived at hub' }])), WAYBILL).events!.map((event) => event.local_time))
      .toEqual(['2026-03-06T15:42:00', '2026-03-05T00:05:00']);
  });

  it('picks the shipment with the waybill, names another waybill and reads other replies as unreadable', () => {
    const other = shipment([{ date: '06/03/2026', time: '10:00', activity: 'Delivered' }], { waybillNumber: 'ADS2603010002' });
    const own = shipment([{ date: '06/03/2026', time: '11:00', activity: 'Out for delivery' }]);
    expect(parseAdsReply(reply(other, own), WAYBILL).last_status_text).toBe('In transit');
    expect(parseAdsReply(reply(other), WAYBILL)).toMatchObject({ canonical_tracking_number: 'ADS2603010002' });
    expect(() => parseAdsReply(reply(shipment([])), WAYBILL)).toThrow(expect.objectContaining({ name: 'NoHistoryError' }));
    for (const body of ['<html></html>', '{}', missing, JSON.stringify({ ok: true, shipments: [] }), reply(other, other),
      reply(shipment([{ date: '30/02/2026', time: '10:00', activity: 'Delivered' }])),
      reply(shipment([{ date: '06/03/2026', time: '25:00', activity: 'Delivered' }])), reply({ waybillNumber: WAYBILL, history: [] })]) {
      expect(() => parseAdsReply(body, WAYBILL), body).toThrow(expect.objectContaining({ kind: 'schema' }));
    }
  });

  it('takes 4 to 40 letters, digits and dashes with a digit', () => {
    expect(normalizeAdsNumber(` ${WAYBILL} `)).toBe(WAYBILL);
    for (const other of ['A1', 'WAYBILL', 'ADS 2603', `${WAYBILL}/..`, '1'.repeat(41)]) {
      expect(() => normalizeAdsNumber(other), other).toThrow(expect.objectContaining({ kind: 'invalid_input' }));
    }
  });
});

describe('ADS International tracker', () => {
  const tracker = (fetcher: typeof fetch) => new AdsTracker({ fetcher, recorder: NOOP_RECORDER });
  const site = (response: () => Response) => vi.fn<typeof fetch>(async (url, init) => {
    expect([String(url), new Headers(init?.headers).get('referer')]).toEqual([adsLookup(WAYBILL), adsPage(WAYBILL)]);
    return response();
  });
  const json = { 'Content-Type': 'application/json; charset=UTF-8' };

  it('asks the waybill on the page\'s endpoint and reads its error codes', async () => {
    await expect(tracker(site(() => new Response(found))).fetch(WAYBILL)).resolves.toMatchObject({ status: 'delivered' });
    await expect(tracker(site(() => new Response(missing, { status: 404, headers: json }))).fetch(WAYBILL)).rejects.toMatchObject({ kind: 'not_found' });
    const refused = JSON.stringify({ ok: false, error: { code: 'invalid_request' } });
    await expect(tracker(site(() => new Response(refused, { status: 400, headers: json }))).fetch(WAYBILL)).rejects.toMatchObject({ kind: 'invalid_input' });
    for (const [response, kind] of [[new Response('<html>Not Found</html>', { status: 404, headers: { 'Content-Type': 'text/html' } }), 'transport'],
      [new Response('', { status: 429 }), 'rate_limited'], [new Response('', { status: 403 }), 'challenge']] as const) {
      await expect(tracker(site(() => response)).fetch(WAYBILL)).rejects.toMatchObject({ kind });
    }
  });
});
