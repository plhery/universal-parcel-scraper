import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { carrierIdFromName } from '../../core/catalog/hints.js';
import { detectCarrierMatch, parseTrackingInput } from '../../core/detection/index.js';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { adapter } from './adapter.js';

// A made-up number, which the tracker answers as unknown.
const UNKNOWN = 'TEST0000000001';
const shared = (name: string) => readFileSync(new URL(`../gzyl/fixtures/${name}`, import.meta.url), 'utf8');
const reply = (body: string) => new Response(body, { headers: { 'Content-Type': 'text/html;charset=UTF-8' } });
const environment = (fetcher: typeof fetch) => ({ fetcher, recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });
const unknownReplies = () => vi.fn<typeof fetch>().mockResolvedValueOnce(reply(shared('no-track.json')))
  .mockResolvedValueOnce(reply(shared('page-unknown.html').replaceAll('NOTFOUND000001', UNKNOWN)));

describe('Shennanxing International', () => {
  it('takes the forwarder’s names, claims SNX and eleven digits, and reads the number out of a link to its tracker', () => {
    for (const name of ['Shennanxing International', 'SNX', '深南兴', '深圳市深南兴国际货运代理有限公司']) expect(carrierIdFromName(name), name).toBe('shennanxing');
    expect(detectCarrierMatch('SNX99000000001')).toMatchObject({ carrier: 'shennanxing', confidence: 'high', candidates: ['shennanxing'] });
    for (const other of [UNKNOWN, 'SNX9900000001', 'SNX990000000011', 'SNX99000000001CN']) expect(detectCarrierMatch(other).candidates ?? [], other).not.toContain('shennanxing');
    expect(parseTrackingInput(`http://www.szsnx.com:8082/trackIndex.htm?documentCode=${UNKNOWN}`))
      .toMatchObject({ trackingNumber: UNKNOWN, carrier: 'shennanxing' });
  });

  it('asks its own Hualei tracker over plain HTTP, and settles the interface’s no-row answer with the page', async () => {
    const fetcher = unknownReplies();
    await expect(adapter(environment(fetcher)).track({ number: ` ${UNKNOWN.toLowerCase()} ` })).rejects.toMatchObject({ kind: 'not_found' });
    expect(fetcher.mock.calls.map(([url, init]) => [String(url), init?.method])).toEqual([
      ['http://www.szsnx.com:8082/selectTrack.htm?documentCode=TEST0000000001', 'GET'], ['http://www.szsnx.com:8082/trackIndex.htm', 'POST'],
    ]);
    await expect(adapter(environment(unknownReplies())).recognize!(UNKNOWN)).resolves.toEqual({ known: false });
  });

  it('shows the order’s data, the hand-over and the delivery, and holds the rows its script wrote ahead as planned steps', async () => {
    const row = (date: string, content: string, location: string, written: string) => ({ track_date: date, track_content: content, track_location: location, track_createdate: written });
    const record = [{ ack: 'true', data: [{ businessStatus: '签收', consigneeCountry: 'CO', trackingNumber: 'SNX99000000001', productKindName: '拉美专线小包(新)', trackDetails: [
      row('2026-02-11 16:04:04', 'Delivered', 'Colombia', '2026-02-24 10:04:14'),
      row('2026-02-10 12:45:30', 'Leaving the sorting center, the package is on the way', 'Colombia', '2026-02-06 16:45:38'),
      row('2026-02-06 16:44:55', 'Delivery to local courier company', 'Colombia', '2026-02-06 16:45:00'),
      row('2026-01-26 11:16:49', '货物电子信息已经收到', '', '2026-01-26 17:46:36'),
    ] }] }];
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(reply(JSON.stringify(record)));
    const result = await adapter(environment(fetcher)).track({ number: 'SNX99000000001' });
    expect(result).toMatchObject({ current_stage: 'delivered', destination_country: 'CO' });
    expect(result.delivery_tracking_number).toBeUndefined();
    expect(result.events!.map((event) => [event.description, event.stage])).toEqual([
      ['Delivered', 'delivered'], ['Delivery to local courier company', 'in_transit'], ['货物电子信息已经收到', 'registered']]);
  });

  it('sends nothing for a number the tracker cannot be asked for', async () => {
    const fetcher = vi.fn<typeof fetch>();
    for (const number of ['TEST', `${UNKNOWN},${UNKNOWN}`, 'x'.repeat(41)]) {
      await expect(adapter(environment(fetcher)).track({ number }), number).rejects.toMatchObject({ kind: 'invalid_input' });
    }
    expect(fetcher).not.toHaveBeenCalled();
  });
});
