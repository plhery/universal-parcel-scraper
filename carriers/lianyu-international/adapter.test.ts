import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { carrierIdFromName } from '../../core/catalog/hints.js';
import { statusMapAnswer } from '../../core/catalog/statusMaps.js';
import { detectCarrierMatch, parseTrackingInput } from '../../core/detection/index.js';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import type { CarrierResult } from '../../core/result/index.js';
import { parseHualeiTrack } from '../gzyl/hualei.js';
import { adapter, TENANT, withRetailOutlet } from './adapter.js';

// A made-up number, which the tracker answers as unknown.
const UNKNOWN = 'TEST0000000001';
const shared = (name: string) => readFileSync(new URL(`../gzyl/fixtures/${name}`, import.meta.url), 'utf8');
const reply = (body: string) => new Response(body, { headers: { 'Content-Type': 'text/html;charset=UTF-8' } });
const environment = (fetcher: typeof fetch) => ({ fetcher, recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });
const unknownReplies = () => vi.fn<typeof fetch>().mockResolvedValueOnce(reply(shared('no-track.json')))
  .mockResolvedValueOnce(reply(shared('page-unknown.html').replaceAll('NOTFOUND000001', UNKNOWN)));

describe('Lianyu International', () => {
  it('takes the forwarder’s names, claims no shape and reads the number out of a link to its tracker', () => {
    for (const name of ['Lianyu International', 'LYGJ Wuliu', 'Shenzhen Lianyu International Freight Forwarding']) expect(carrierIdFromName(name), name).toBe('lianyu-international');
    expect(detectCarrierMatch(UNKNOWN).candidates ?? []).not.toContain('lianyu-international');
    expect(parseTrackingInput(`http://www.lygjexpress.cn:8082/trackIndex.htm?documentCode=${UNKNOWN}`))
      .toMatchObject({ trackingNumber: UNKNOWN, carrier: 'lianyu-international' });
  });

  it('asks its own Hualei tracker over plain HTTP, and settles the interface’s no-row answer with the page', async () => {
    const fetcher = unknownReplies();
    await expect(adapter(environment(fetcher)).track({ number: ` ${UNKNOWN.toLowerCase()} ` })).rejects.toMatchObject({ kind: 'not_found' });
    expect(fetcher.mock.calls.map(([url, init]) => [String(url), init?.method])).toEqual([
      ['http://www.lygjexpress.cn:8082/selectTrack.htm?documentCode=TEST0000000001', 'GET'], ['http://www.lygjexpress.cn:8082/trackIndex.htm', 'POST'],
    ]);
    await expect(adapter(environment(unknownReplies())).recognize!(UNKNOWN)).resolves.toEqual({ known: false });
  });

  it('names the retail outlet DHL’s row gives while the parcel waits there and once it was collected there', () => {
    const waiting = { stage: 'ready_for_pickup', description: 'The shipment is available for pickup at retail outlet Beispielstr. 12 Musterstadt.' };
    const read = (...events: CarrierResult['events'] & object) => withRetailOutlet({ events }).pickup_point;
    expect(read(waiting, { stage: 'failed_attempt', description: 'The shipment could not be delivered' })).toBe('Beispielstr. 12 Musterstadt');
    expect(read({ stage: 'delivered', description: 'The shipment has been successfully delivered.' }, waiting)).toBe('Beispielstr. 12 Musterstadt');
    // Sent out again, or an outlet the row does not name.
    expect(read({ stage: 'out_for_delivery', description: 'The shipment has been loaded onto the delivery vehicle.' }, waiting)).toBeUndefined();
    expect(read({ ...waiting, description: 'The shipment is available for pick-up from the retail outlet as of now.' })).toBeUndefined();
  });

  it('keeps a missed delivery over DHL’s “Being delivered.” hours later, on the way to the outlet and no round', () => {
    const row = (content: string, clock: string) => ({ track_content: content, track_date: clock, track_createdate: '', track_location: '', track_kind: '', track_signperson: '' });
    const record = [{ ack: 'true', data: [{ businessId: '1', businessStatusCode: 'TS', business_seqinvoicecode: UNKNOWN, consigneeCountry: 'DE', trackDetails: [
      row('Being delivered.', '2026-02-11 16:43:29'), row('The shipment could not be delivered, and the recipient has been notified.', '2026-02-11 13:08:51'),
      row('The shipment has been loaded onto the delivery vehicle.', '2026-02-11 08:52:17')] }] }];
    const result = parseHualeiTrack(record, UNKNOWN, TENANT, Date.parse('2026-02-12T04:17:36Z'))!;
    expect(result.events?.map(({ stage, stage_source }) => [stage, stage_source])).toEqual([
      ['failed_attempt', 'none'], ['failed_attempt', 'carrier_map'], ['out_for_delivery', 'carrier_map']]);
    expect(result.current_stage).toBe('failed_attempt');
    expect(statusMapAnswer({ carrier: 'lianyu-international', providerCode: null, description: 'Being delivered.' })).toMatchObject({ kind: 'intentional_gap' });
  });

  it('sends nothing for a number the tracker cannot be asked for', async () => {
    const fetcher = vi.fn<typeof fetch>();
    for (const number of ['TEST', `${UNKNOWN},${UNKNOWN}`, 'x'.repeat(41)]) {
      await expect(adapter(environment(fetcher)).track({ number }), number).rejects.toMatchObject({ kind: 'invalid_input' });
    }
    expect(fetcher).not.toHaveBeenCalled();
  });
});
