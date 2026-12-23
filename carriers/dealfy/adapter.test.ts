import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { recognitionAskedCarriers } from '../../core/catalog/recognition.js';
import { statusMapAnswer } from '../../core/catalog/statusMaps.js';
import { detectCarrierMatch, parseTrackingInput } from '../../core/detection/index.js';
import { parcelTrackingLinks } from '../../core/catalog/parcel.js';
import { normalizeCarrierResult } from '../../core/result/index.js';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { gfsQuery } from '../gfs-express/adapter.js';
import { adapter, DealfyTracker } from './adapter.js';

const numbers = JSON.parse(readFileSync(new URL('./numbers.json', import.meta.url), 'utf8')) as { records: { number: string; evidence: string }[] };
// The reader's parcel posted in the request to support Dealfy.
const NUMBER = numbers.records.find(record => record.evidence === 'public_shipment_report')!.number;
const UNKNOWN = 'DLY0000000000017';
const reply = (name: string) => JSON.parse(readFileSync(new URL(`./fixtures/${name}.json`, import.meta.url), 'utf8'));
const json = (body: unknown) => new Response(JSON.stringify(body), { status: 200, headers: { 'Content-Type': 'application/json;charset=UTF-8' } });

describe('Dealfy tracking', () => {
  it("asks GFS's host of the group's gateway, which answers without Dealfy's Turnstile token", async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(json(reply('refused')));
    const now = () => 1797437125000;
    const result = normalizeCarrierResult(await new DealfyTracker({ fetcher, now }).fetch(NUMBER.toLowerCase()));
    const [url, init] = fetcher.mock.calls[0]!;
    expect(String(url)).toBe(`https://gw.gfsxpress.com/gw/dwp.silk.outerPackageTracking/2?${gfsQuery(NUMBER, now())}`);
    expect(init).toMatchObject({ headers: expect.objectContaining({ Origin: 'https://track.gfsxpress.com' }) });

    // The refused round decides; the call centre's later calls are notices that keep its stage.
    expect(result).toMatchObject({ current_stage: 'failed_attempt', current_stage_source: 'carrier_map',
      last_status_text: 'Delivery Failed-Parcel refused by customer', last_update: '2026-12-16T06:15:00Z', destination_country: 'AE' });
    expect(result.events?.map(event => [event.description, event.stage ?? null])).toEqual([
      ['Callcenter call - Start', null],
      ['Callcenter call - Start', null],
      ['Delivery Failed-Parcel refused by customer', 'failed_attempt'],
      ['Out for delivery', 'out_for_delivery'],
      ['Parcel picked up from customs', 'in_transit'],
      ['Arrived at distribution center', 'in_transit'],
      ['Customs Clearance Delivery', 'in_transit'],
      ['Customs Clearance Completed', 'in_transit'],
      ['Under Customs Clearance', 'customs'],
      ['Parcel picked up from destination airport', 'in_transit'],
      ['Arrive at the port of destination', 'in_transit'],
      ['Departed from parcel origin port', 'in_transit'],
      ["Shipment Accepted at Airline's Center", 'in_transit'],
      ['Parcel sent', 'in_transit'],
      ['Parcel received and inbound', 'in_transit'],
      ['Data Registered', 'registered'],
    ]);
  });

  it("reads Dealfy's scans by GFS's map, the call centre's as a notice", () => {
    expect(statusMapAnswer({ carrier: 'dealfy', description: 'Delivery Failed-Parcel refused by customer' })).toEqual({ kind: 'mapped', stage: 'failed_attempt' });
    expect(statusMapAnswer({ carrier: 'dealfy', description: 'Callcenter call - Start' }))
      .toEqual({ kind: 'intentional_gap', note: expect.stringMatching(/keeps the stage it had/) });
  });

  it('keeps a number the gateway echoes without scans inconclusive, under Dealfy\'s name, and refuses a malformed one unasked', async () => {
    const fetcher = vi.fn<typeof fetch>(() => Promise.resolve(json(reply('unknown'))));
    const instance = adapter({ fetcher, trawl: null, browserExecutablePath: null, recorder: NOOP_RECORDER, env: {} });
    const metadata = JSON.parse(readFileSync(new URL('./carrier.json', import.meta.url), 'utf8'));
    expect(metadata.tracking.steps).toEqual(instance.steps);
    expect(instance.recognize).toBeUndefined();
    await expect(instance.track({ number: UNKNOWN }, {})).rejects.toMatchObject({ kind: 'indeterminate', reason: 'portal_not_found', provider: 'Dealfy' });
    await expect(instance.track({ number: NUMBER }, {})).rejects.toMatchObject({ kind: 'indeterminate', provider: 'Dealfy' });

    fetcher.mockClear();
    await expect(instance.track({ number: 'DLY,1' }, {})).rejects.toMatchObject({ kind: 'invalid_input', provider: 'Dealfy' });
    expect(fetcher).not.toHaveBeenCalled();
  });

  it('names Dealfy for DLY and thirteen digits, which then need no recognition', () => {
    for (const number of [NUMBER, UNKNOWN]) {
      expect(detectCarrierMatch(number)).toEqual({ carrier: 'dealfy', confidence: 'high', candidates: ['dealfy'], preferred: [] });
      expect(recognitionAskedCarriers(number)).toEqual([]);
    }
    for (const near of ['DLY000000000001', 'DLY00000000000177', 'DLX0000000000017', 'XDLY0000000000017', 'DLY000000000001A']) {
      expect(detectCarrierMatch(near)?.candidates ?? [], near).not.toContain('dealfy');
    }
  });

  it("links to Dealfy's tracker, and reads the number from its links and Fordeal's copy", () => {
    expect(parcelTrackingLinks({ carrier: 'dealfy', trackingNumber: UNKNOWN }, 'en')[0]?.url)
      .toBe(`https://track.dealfy.com/#/track-order?trackingStr=${UNKNOWN}`);
    for (const link of [`https://track.dealfy.com/#/track-order?trackingStr=${UNKNOWN}`,
      `https://www.fordeal.com/track/dealfy.html#/track-order?trackingStr=${UNKNOWN}`]) {
      expect(parseTrackingInput(link), link).toMatchObject({ trackingNumber: UNKNOWN, carrier: 'dealfy', source: 'link' });
    }
  });
});
