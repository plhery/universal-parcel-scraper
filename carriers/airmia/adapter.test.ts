import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { carrierIdFromName } from '../../core/catalog/hints.js';
import { statusMapAnswer } from '../../core/catalog/statusMaps.js';
import { detectCarrierMatch, parseTrackingInput } from '../../core/detection/index.js';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { parseHualeiTrack } from '../gzyl/hualei.js';
import { adapter, TENANT } from './adapter.js';

// A made-up number, which the tracker answers as unknown.
const UNKNOWN = 'TEST0000000001';
const shared = (name: string) => readFileSync(new URL(`../gzyl/fixtures/${name}`, import.meta.url), 'utf8');
const reply = (body: string) => new Response(body, { headers: { 'Content-Type': 'text/html;charset=UTF-8' } });
const environment = (fetcher: typeof fetch) => ({ fetcher, recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });
const unknownReplies = () => vi.fn<typeof fetch>().mockResolvedValueOnce(reply(shared('no-track.json')))
  .mockResolvedValueOnce(reply(shared('page-unknown.html').replaceAll('NOTFOUND000001', UNKNOWN)));

describe('Airmia', () => {
  it('takes the forwarder’s names, offers HM and sixteen digits alone, and reads the number out of a link to its tracker', () => {
    for (const name of ['Airmia', '航美供应链', '深圳市航美供应链有限公司']) expect(carrierIdFromName(name), name).toBe('airmia');
    expect(detectCarrierMatch(UNKNOWN).candidates ?? []).not.toContain('airmia');
    // Made-up numbers.
    expect(detectCarrierMatch('HM9999999999999980')).toMatchObject({ carrier: 'unknown', confidence: 'low', candidates: ['airmia'] });
    for (const other of ['HM999999999999998', 'HM99999999999999980', 'HN9999999999999980', 'XHM9999999999999980', 'HM999999999999998X']) {
      expect(detectCarrierMatch(other).candidates ?? [], other).not.toContain('airmia');
    }
    expect(parseTrackingInput(`http://www.airmia.cn:8082/trackIndex.htm?documentCode=${UNKNOWN}`))
      .toMatchObject({ trackingNumber: UNKNOWN, carrier: 'airmia' });
  });

  it('asks its own Hualei tracker over plain HTTP, and settles the interface’s no-row answer with the page', async () => {
    const fetcher = unknownReplies();
    await expect(adapter(environment(fetcher)).track({ number: ` ${UNKNOWN.toLowerCase()} ` })).rejects.toMatchObject({ kind: 'not_found' });
    expect(fetcher.mock.calls.map(([url, init]) => [String(url), init?.method])).toEqual([
      ['http://www.airmia.cn:8082/selectTrack.htm?documentCode=TEST0000000001', 'GET'], ['http://www.airmia.cn:8082/trackIndex.htm', 'POST'],
    ]);
    await expect(adapter(environment(unknownReplies())).recognize!(UNKNOWN)).resolves.toEqual({ known: false });
  });

  it('reads the landing and the customs after it, and keeps the stage of the scan before the platform’s note on the delivery number', () => {
    const row = (content: string, clock: string) => ({ track_content: content, track_date: clock, track_createdate: '', track_location: '', track_kind: '', track_signperson: '' });
    const record = [{ ack: 'true', data: [{ businessId: '1', businessStatusCode: 'TS', business_seqinvoicecode: UNKNOWN, consigneeCountry: 'DE', trackDetails: [
      row('Start Customs clearance', '2026-02-11 19:20:05'), row('Parcel has arrived at the airport', '2026-02-11 16:43:29'), row('回传转单号=>成功[0]', '2026-02-11 08:52:17'),
      row('Parcel received at Shenzhen Sorting Centre', '2026-02-10 13:08:51')] }] }];
    expect(parseHualeiTrack(record, UNKNOWN, TENANT, Date.parse('2026-02-12T04:17:36Z'))!.events?.map(({ stage, stage_source }) => [stage, stage_source]))
      .toEqual([['customs', 'carrier_map'], ['in_transit', 'carrier_map'], ['accepted', 'none'], ['accepted', 'carrier_map']]);
    expect(statusMapAnswer({ carrier: 'airmia', providerCode: null, description: '回传转单号=>成功[0]' })).toMatchObject({ kind: 'intentional_gap' });
  });

  it('sends nothing for a number the tracker cannot be asked for', async () => {
    const fetcher = vi.fn<typeof fetch>();
    for (const number of ['TEST', `${UNKNOWN},${UNKNOWN}`, 'x'.repeat(41)]) {
      await expect(adapter(environment(fetcher)).track({ number }), number).rejects.toMatchObject({ kind: 'invalid_input' });
    }
    expect(fetcher).not.toHaveBeenCalled();
  });
});
