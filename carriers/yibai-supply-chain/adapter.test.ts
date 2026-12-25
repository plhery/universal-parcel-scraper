import { describe, expect, it, vi } from 'vitest';
import { deliveryHandoff } from '../../core/catalog/handoff.js';
import { carrierIdFromName } from '../../core/catalog/hints.js';
import { statusMapAnswer } from '../../core/catalog/statusMaps.js';
import { detectCarrierMatch } from '../../core/detection/index.js';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { parseNiumaiReply } from '../ywycgj/niumai.js';
import { adapter, YIBAI } from './adapter.js';
import carrier from './carrier.json' with { type: 'json' };

// A made-up number, and the API's answer for a number the firm does not hold, as it gave it.
const UNKNOWN = 'TEST0000000001';
const NOT_FOUND = '{"code":101,"message":"对象不存在"}';
const reply = (body: string) => new Response(body, { status: 200, headers: { 'Content-Type': 'application/json' } });
const environment = (fetcher: typeof fetch) => ({ fetcher, recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });

describe('Yibai Supply Chain on Niumai’s order system', () => {
  it('takes the firm’s names and claims no shape', () => {
    for (const name of ['YIBAI', '易佰', '义乌市易佰供应链管理有限公司', 'Yibai Supply Chain']) expect(carrierIdFromName(name), name).toBe('yibai-supply-chain');
    expect(detectCarrierMatch(UNKNOWN).candidates ?? []).not.toContain('yibai-supply-chain');
  });

  it('asks the API its tracking page names, and reads code 101 as not found', async () => {
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async () => reply(NOT_FOUND));
    await expect(adapter(environment(fetcher)).track({ number: ` ${UNKNOWN.toLowerCase()} ` })).rejects.toMatchObject({ kind: 'not_found' });
    expect(String(fetcher.mock.calls[0]![0])).toBe(`http://183.134.79.152:3000/api/traces/${UNKNOWN}`);
    expect(fetcher.mock.calls[0]![1]).toMatchObject({ redirect: 'manual', headers: { Referer: 'http://183.134.79.152:8282/track.html' } });
    await expect(adapter(environment(fetcher)).recognize!(UNKNOWN)).resolves.toEqual({ known: false });
  });

  it('reads a found waybill’s rows, which state their instants, newest first', () => {
    const body = JSON.stringify({ code: 0, data: { no: UNKNOWN, status: 5, traces: [
      { happened_at: '2026-10-13T06:00:00.000Z', place: '', detail: 'Customs Clearance In Process' },
      { happened_at: '2026-10-05T12:00:00.000Z', place: 'YIWU', detail: 'Departed from sorting center' },
      { happened_at: '2026-10-05T03:30:00.000Z', place: '', detail: 'Shipment information received' },
    ] } });
    const result = parseNiumaiReply(body, UNKNOWN, YIBAI);
    expect(result).toMatchObject({ current_stage: 'customs', last_update: '2026-10-13T06:00:00.000Z' });
    expect(result.events?.map((event) => event.location ?? null)).toEqual([null, 'YIWU', null]);
  });

  it('follows the parcel under the reference its line names for the carrier that takes it on, to the country it names', () => {
    // Synthetic rows in the line's wording; the reference is a made-up postal item with a valid check digit.
    const rows = [
      { happened_at: '2026-10-13T06:00:00.000Z', place: '', detail: 'Customs Clearance In Process' },
      { happened_at: '2026-10-07T10:00:00.000Z', place: '', detail: 'Departed Example Facility, Carrier Tracking Number: RB123456785CY' },
      { happened_at: '2026-10-06T10:00:00.000Z', place: '', detail: 'Acceptance, Sent To Cyprus' },
      { happened_at: '2026-10-05T03:30:00.000Z', place: '', detail: 'Shipment information received' },
    ];
    const result = parseNiumaiReply(JSON.stringify({ code: 0, data: { no: UNKNOWN, status: 5, traces: rows } }), UNKNOWN, YIBAI);
    expect(result).toMatchObject({ delivery_tracking_number: 'RB123456785CY', destination_country: 'CY' });
    expect(result.events?.[1]?.description).toBe('Departed Example Facility, Carrier Tracking Number: RB123456785CY');
    expect(deliveryHandoff('yibai-supply-chain', UNKNOWN, result)).toEqual({ carrier: 'cyprus-post', number: 'RB123456785CY', basis: 'destination' });
    // A row naming the number asked names no other carrier's, and a waybill whose rows name none has no delivery number.
    const own = rows.map((row) => ({ ...row, detail: row.detail.replace('RB123456785CY', UNKNOWN) }));
    for (const traces of [own, [rows[3]!]]) {
      const read = parseNiumaiReply(JSON.stringify({ code: 0, data: { no: UNKNOWN, status: 5, traces } }), UNKNOWN, YIBAI);
      expect(read).not.toHaveProperty('delivery_tracking_number');
    }
  });

  it('reads the line’s acceptance naming the country it sends the parcel to as a hand-over on the way, as every Niumai firm', () => {
    const rows = [
      { happened_at: '2026-10-06T10:00:00.000Z', place: '', detail: 'Acceptance, Sent To Sampleland' },
      { happened_at: '2026-10-05T12:00:00.000Z', place: 'EXAMPLE', detail: 'Departed from sorting center' },
    ];
    const result = parseNiumaiReply(JSON.stringify({ code: 0, data: { no: UNKNOWN, status: 5, traces: rows } }), UNKNOWN, YIBAI);
    expect(result).toMatchObject({ current_stage: 'in_transit', current_stage_source: 'carrier_map' });
    expect(result.events?.[0]).toMatchObject({ stage: 'in_transit', stage_source: 'carrier_map' });
    for (const firm of ['yibai-supply-chain', 'ywycgj', 'zjhcexp']) {
      expect(statusMapAnswer({ carrier: firm, providerCode: null, description: 'Acceptance, Sent To Sampleland' }), firm).toEqual({ kind: 'mapped', stage: 'in_transit' });
      expect(statusMapAnswer({ carrier: firm, providerCode: null, description: 'Acceptance' }), firm).toEqual({ kind: 'unknown' });
    }
  });

  it('links the tracking page with the number and the site’s contact page, over plain HTTP', () => {
    expect(carrier.portal.url).toBe('http://183.134.79.152:8282/track.html?track_number={trackingNumber}');
    expect(carrier.portal.helpUrl).toBe('http://www.100-ex.com/pages/concat.php');
    expect(carrier.portal).not.toHaveProperty('canaryUrl');
  });
});
