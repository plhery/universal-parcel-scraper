import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { carrierIdFromName } from '../../core/catalog/hints.js';
import { statusMapAnswer } from '../../core/catalog/statusMaps.js';
import { detectCarrierMatch } from '../../core/detection/index.js';
import { normalizeStatusWording } from '../../core/status/statusMap.js';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { adapter, TengyunTracker } from './adapter.js';
import { parseTengyunPage, parseTengyunTrack, repeatsTengyunRow, TENGYUN_ORIGIN, tengyunClock } from './parser.js';
import { statusMap } from './status.js';
import statuses from './statuses.json' with { type: 'json' };

// The public sample in numbers.json, which the fixture answers, FedEx's number for it, and an unused number in Tengyun's layout.
const NUMBER = 'XCTY0000041427';
const FEDEX = '380546291056';
const UNKNOWN = 'XCTY0000000000';
// The lookup's moment, after the fixture's newest row.
const READ_AT = Date.parse('2026-11-30T00:00:00Z');
type Reply = ReturnType<typeof JSON.parse>;
const fixture = (name: string): Reply => JSON.parse(readFileSync(new URL(`./fixtures/${name}.json`, import.meta.url), 'utf8'));
const page = (name: string) => readFileSync(new URL(`./fixtures/${name}.html`, import.meta.url), 'utf8');
const json = (body: unknown) => new Response(JSON.stringify(body), { headers: { 'Content-Type': 'text/html;charset=UTF-8' } });
const html = (body: string, init: ResponseInit = {}) => new Response(body, { status: 200, headers: { 'Content-Type': 'text/html;charset=utf-8' }, ...init });
const environment = (fetcher: typeof fetch) => ({ fetcher, recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });
const row = (content: string, location = '', code = '') => ({ clock: '2026-04-14 19:13:06', content, location, code });

describe('Tengyun International numbers', () => {
  it('takes the forwarder’s names', () => {
    for (const name of ['Tengyun International', 'Tengyun', 'XCTY', '许昌腾云', '许昌腾云供应链服务有限公司']) {
      expect(carrierIdFromName(name), name).toBe('tengyun');
    }
  });

  it('offers its layout with low confidence', () => {
    expect(detectCarrierMatch(NUMBER)).toMatchObject({ carrier: 'unknown', confidence: 'low', candidates: ['tengyun'] });
    expect(detectCarrierMatch('XCTY000004142')).not.toMatchObject({ candidates: expect.arrayContaining(['tengyun']) });
  });
});

describe('Tengyun International tracking adapter', () => {
  it('asks its Hualei tracker by its address over plain HTTP', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(json(fixture('delivered')));
    await expect(new TengyunTracker({ fetcher, recorder: NOOP_RECORDER }).fetch(` ${NUMBER.toLowerCase()} `))
      .resolves.toMatchObject({ current_stage: 'delivered', destination_country: 'US' });
    const [url, init] = fetcher.mock.calls[0]!;
    expect(String(url)).toBe(`http://152.136.18.179:8082/selectTrack.htm?documentCode=${NUMBER}`);
    expect(TENGYUN_ORIGIN).toBe('http://152.136.18.179:8082');
    expect(init).toMatchObject({ method: 'GET', redirect: 'manual', signal: expect.any(AbortSignal) });
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(adapter(environment(fetcher))).toMatchObject({ id: 'tengyun', recordsSteps: true, steps: ['direct', 'retry'] });
  });

  it('reads a parcel FedEx delivered, each FedEx scan once, on its wall clock, and hands it to FedEx', () => {
    const result = parseTengyunTrack(fixture('delivered'), NUMBER, READ_AT)!;
    expect(result).toMatchObject({
      status: 'delivered', current_stage: 'delivered', current_stage_source: 'carrier_map',
      last_status_text: 'Delivered,Left at front door. Signature Service not requested.', last_update: null,
      last_update_local: '2026-04-20T11:06:35', service_name: 'TY-FEDEX', destination_country: 'US',
      delivery_carrier: 'fedex', delivery_tracking_number: FEDEX,
    });
    // FedEx's number is the record's tracking number: it is the hand-off, not Tengyun's own.
    expect(result).not.toHaveProperty('canonical_tracking_number');
    const events = result.events!;
    // Thirty-six rows: FedEx's thirteen pairs in English and Chinese are read once each, in English.
    expect(events).toHaveLength(23);
    expect(events.filter((event) => /\p{Script=Han}/u.test(event.description!))).toEqual([]);
    expect(events[0]).toMatchObject({ local_time: '2026-04-20T11:06:35', location: 'Vallejo US', stage: 'delivered' });
    expect(events[3]).toMatchObject({ local_time: '2026-04-19T06:44:14', description: 'Delivery exception,Customer not available or business closed',
      stage: 'failed_attempt' });
    expect(events.find((event) => event.location === 'ZHENGZHOU, CN' && event.description === 'Picked up'))
      .toMatchObject({ local_time: '2026-04-14T23:03:59', stage: 'in_transit' });
    // FedEx's label data, written after it carries the parcel, keeps the stage of the scan before it.
    expect(events.find((event) => event.description === 'Shipment information sent to FedEx'))
      .toMatchObject({ location: 'US', stage: 'in_transit', stage_source: 'none' });
    expect(events.find((event) => event.description?.startsWith('in transit via fedex')))
      .toMatchObject({ location: 'United States', stage: 'in_transit', stage_source: 'carrier_map' });
    // Tengyun's own rows are on the platform's Beijing clock, in the English the platform's other tenants give them.
    expect(events.slice(-3)).toEqual([
      expect.objectContaining({ time: '2026-04-14T19:13:06+08:00', description: 'Goods leave the operation center', location: 'XUCHANG',
        provider_code: 'SHIPMENT', stage: 'in_transit' }),
      expect.objectContaining({ time: '2026-04-14T18:38:14+08:00', description: 'Arrived at the receiving point', provider_code: 'ARRIVAL',
        stage: 'accepted' }),
      expect.objectContaining({ time: '2026-04-14T10:36:31+08:00', description: 'The electronic cargo information has been received',
        stage: 'registered' }),
    ]);
    expect(events.slice(0, -3).every((event) => event.local_time && !event.time)).toBe(true);
  });

  it('names the recipient and who signed, and never the shipper, the account or the reference', () => {
    const reply = fixture('delivered');
    const [record] = reply[0].data;
    Object.assign(record, {
      consignee_name: 'Synthetic Recipient', consignee_address: '1 Synthetic Street', consignee_postcode: '00000', shipper_name: 'Synthetic Shipper',
      customer_code: 'SYNTHCUSTOMER', referenceNumber: 'WO111111111111111111', trackSignperson: 'Synthetic Signer',
      signature_image: 'https://example.invalid/signature.png', delivery_receipt_picture: 'https://example.invalid/receipt.png',
    });
    for (const detail of record.trackDetails) Object.assign(detail, { track_signperson: 'Synthetic Signer', track_zippost: '00000' });
    const result = parseTengyunTrack(reply, NUMBER, READ_AT)!;
    expect(result.events).toHaveLength(23);
    expect(result).toMatchObject({ receiver_name: 'Synthetic Recipient', receiver_address: '1 Synthetic Street, 00000', signed_by: 'Synthetic Signer' });
    expect(JSON.stringify(result)).not.toMatch(/Synthetic Shipper|SYNTH|WO1111|example\.invalid/);
  });

  it('reads the line’s rows on the platform’s clock and FedEx’s on their wall clocks', () => {
    expect(tengyunClock(row('货物离开操作中心', 'XUCHANG', 'SHIPMENT'))).toBe('platform');
    expect(tengyunClock(row('货物电子信息已经收到'))).toBe('platform');
    expect(tengyunClock(row('Picked up', 'ZHENGZHOU, CN'))).toBe('wall');
    expect(tengyunClock(row('Delivered,Left at front door. Signature Service not requested.', 'Vallejo US'))).toBe('wall');
  });

  it('folds the Chinese copy of a FedEx scan into its English one', () => {
    expect(repeatsTengyunRow('抵达 FedEx 服务站', 'Arrived at FedEx location')).toBe(true);
    expect(repeatsTengyunRow('已收取', 'Picked up')).toBe(true);
    // A Chinese copy the map does not know yet folds too; one the map gives other English does not.
    expect(repeatsTengyunRow('已到达 FedEx 枢纽', 'Arrived at FedEx hub')).toBe(true);
    expect(repeatsTengyunRow('已收取', 'Arrived at FedEx location')).toBe(false);
    expect(repeatsTengyunRow('Arrived at FedEx location', '抵达 FedEx 服务站')).toBe(false);
    expect(repeatsTengyunRow('Picked up', 'Picked up')).toBe(false);
  });

  it('reads the no-row answer for an unknown number, which the page settles as not found', async () => {
    expect(parseTengyunTrack(fixture('no-track'), UNKNOWN, READ_AT)).toBeNull();
    const fetcher = vi.fn<typeof fetch>().mockResolvedValueOnce(json(fixture('no-track'))).mockResolvedValueOnce(html(page('page-unknown')));
    await expect(adapter(environment(fetcher)).track({ number: UNKNOWN })).rejects.toMatchObject({ kind: 'not_found' });
    expect(fetcher.mock.calls[1]![0]).toEqual(new URL(`${TENGYUN_ORIGIN}/trackIndex.htm`));
    expect(fetcher.mock.calls[1]![1]).toMatchObject({ method: 'POST' });
    expect(() => parseTengyunPage(page('page-unknown'), UNKNOWN, READ_AT)).toThrow(expect.objectContaining({ kind: 'not_found' }));
  });

  it('recognizes by the same lookup', async () => {
    const unknown = vi.fn<typeof fetch>().mockResolvedValueOnce(json(fixture('no-track'))).mockResolvedValueOnce(html(page('page-unknown')));
    await expect(adapter(environment(unknown)).recognize!(UNKNOWN)).resolves.toEqual({ known: false });
    const known = vi.fn<typeof fetch>().mockResolvedValue(json(fixture('delivered')));
    await expect(adapter(environment(known)).recognize!(NUMBER)).resolves.toMatchObject({ known: true });
  });

  it('refuses a number the tracker cannot be asked for without a request', async () => {
    const fetcher = vi.fn<typeof fetch>();
    for (const number of ['XCTY', `${NUMBER},${UNKNOWN}`]) {
      await expect(adapter(environment(fetcher)).track({ number }), number).rejects.toMatchObject({ kind: 'invalid_input' });
    }
    expect(fetcher).not.toHaveBeenCalled();
  });

  it('reads a block page, a redirect, a changed reply and a 429 as failures, never as not found', async () => {
    const track = (response: Response) => adapter(environment(vi.fn<typeof fetch>().mockResolvedValue(response))).track({ number: NUMBER });
    await expect(track(html('<html><head><title>验证码</title></head><body>aliyun_waf</body></html>'))).rejects.toMatchObject({ kind: 'challenge' });
    // The host name gets DNSPod's block page by a redirect; the address never should.
    await expect(track(html('', { status: 302, headers: { Location: 'https://dnspod.qcloud.com/static/webblock.html?d=example.invalid' } })))
      .rejects.toMatchObject({ kind: 'transport' });
    await expect(track(json([{ ack: 'true', data: {} }]))).rejects.toMatchObject({ kind: 'schema' });
    await expect(track(json([{ ack: 'false', message: '系统繁忙' }]))).rejects.toMatchObject({ kind: 'indeterminate' });
    await expect(track(html('', { status: 429 }))).rejects.toMatchObject({ kind: 'rate_limited' });
  });

  it('maps every wording it lists', () => {
    for (const entry of statuses.entries) {
      expect(statusMap.stage(null, normalizeStatusWording(entry.wording)) ?? null, entry.wording).toBe(entry.stage);
    }
    expect(statusMap.stage(null, normalizeStatusWording(`in transit via fedex tracking number:${FEDEX}`))).toBe('in_transit');
    expect(statusMapAnswer({ carrier: 'tengyun', description: 'Shipment information sent to FedEx' }))
      .toMatchObject({ kind: 'intentional_gap' });
    expect(statusMapAnswer({ carrier: 'tengyun', description: 'On FedEx vehicle for delivery' }))
      .toEqual({ kind: 'mapped', stage: 'out_for_delivery' });
  });
});
