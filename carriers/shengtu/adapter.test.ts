import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { carrierIdFromName } from '../../core/catalog/hints.js';
import { statusMapAnswer } from '../../core/catalog/statusMaps.js';
import { detectCarrierMatch } from '../../core/detection/index.js';
import { normalizeStatusWording } from '../../core/status/statusMap.js';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { adapter, ShengtuTracker } from './adapter.js';
import { parseShengtuPage, parseShengtuTrack, SHENGTU_ORIGIN, shengtuClock, splitShengtuRow } from './parser.js';
import { statusMap } from './status.js';
import statuses from './statuses.json' with { type: 'json' };

// The public sample in numbers.json, which the fixture answers, and an unused number in SHENGTU's layout.
const NUMBER = 'ST0000294078NB';
const UNKNOWN = 'ST0000000000NB';
// The lookup's moment, after the fixture's newest row.
const READ_AT = Date.parse('2026-11-30T00:00:00Z');
type Reply = ReturnType<typeof JSON.parse>;
const fixture = (name: string): Reply => JSON.parse(readFileSync(new URL(`./fixtures/${name}.json`, import.meta.url), 'utf8'));
const page = (name: string) => readFileSync(new URL(`./fixtures/${name}.html`, import.meta.url), 'utf8');
const json = (body: unknown) => new Response(JSON.stringify(body), { headers: { 'Content-Type': 'text/html;charset=UTF-8' } });
const html = (body: string, init: ResponseInit = {}) => new Response(body, { status: 200, headers: { 'Content-Type': 'text/html;charset=utf-8' }, ...init });
const environment = (fetcher: typeof fetch) => ({ fetcher, recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });
const row = (content: string, location = '', code = '') => ({ clock: '2026-07-28 09:00:18', content, location, code });

describe('SHENGTU numbers', () => {
  it('takes the forwarder’s names', () => {
    for (const name of ['SHENGTU', 'Shengtu', 'JYST', '嘉运晟途', '深圳市嘉运晟途跨境供应链有限公司']) {
      expect(carrierIdFromName(name), name).toBe('shengtu');
    }
  });

  it('offers its layout with low confidence', () => {
    expect(detectCarrierMatch(NUMBER)).toMatchObject({ carrier: 'unknown', confidence: 'low', candidates: ['shengtu'] });
    expect(detectCarrierMatch('ST000029407NB')).not.toMatchObject({ candidates: expect.arrayContaining(['shengtu']) });
  });
});

describe('SHENGTU tracking adapter', () => {
  it('asks its Hualei tracker by its address over plain HTTP', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(json(fixture('delivered')));
    await expect(new ShengtuTracker({ fetcher, recorder: NOOP_RECORDER }).fetch(` ${NUMBER.toLowerCase()} `))
      .resolves.toMatchObject({ current_stage: 'delivered', destination_country: 'GB' });
    const [url, init] = fetcher.mock.calls[0]!;
    expect(String(url)).toBe(`http://106.55.154.6:8082/selectTrack.htm?documentCode=${NUMBER}`);
    expect(SHENGTU_ORIGIN).toBe('http://106.55.154.6:8082');
    expect(init).toMatchObject({ method: 'GET', redirect: 'manual', signal: expect.any(AbortSignal) });
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(adapter(environment(fetcher))).toMatchObject({ id: 'shengtu', recordsSteps: true, steps: ['direct', 'retry'] });
  });

  it('reads a parcel delivered in the United Kingdom, the copied rows at their facilities and on their wall clocks', () => {
    const result = parseShengtuTrack(fixture('delivered'), NUMBER, READ_AT)!;
    expect(result).toMatchObject({
      status: 'delivered', current_stage: 'delivered', current_stage_source: 'carrier_map',
      last_status_text: 'Your express has been delivered', last_update: null, last_update_local: '2026-07-28T13:57:39',
      service_name: 'ST UK General Goods Line', destination_country: 'GB',
    });
    // No row names a hand-off: the line copies the last-mile carrier's scans without its number.
    expect(result).not.toHaveProperty('delivery_carrier');
    expect(result).not.toHaveProperty('delivery_tracking_number');
    const events = result.events!;
    expect(events).toHaveLength(17);
    expect(events.slice(0, 3)).toEqual([
      expect.objectContaining({ local_time: '2026-07-28T13:57:39', description: 'Your express has been delivered', location: '伦敦', stage: 'delivered' }),
      expect.objectContaining({ local_time: '2026-07-28T09:00:18', description: 'Out for delivery', location: 'Ilkley DO, GB', stage: 'out_for_delivery' }),
      expect.objectContaining({ local_time: '2026-07-27T16:35:35', description: 'Shipment in transit. Thanks for your waiting.', location: 'Leeds MC, GB',
        stage: 'in_transit' }),
    ]);
    // Import clearance, in Chinese, shows the map's English; its kind before an English row goes.
    expect(events.filter((event) => event.description === 'Customs clearance started').map((event) => event.local_time))
      .toEqual(['2026-07-27T10:18:00', '2026-07-25T10:18:00']);
    expect(events.find((event) => event.description === 'Released by customs')).toMatchObject({ stage: 'in_transit', location: '伦敦' });
    expect(events.filter((event) => /\p{Script=Han}| - /u.test(event.description!))).toEqual([]);
    // The airport in brackets in the export row is its place; the row is on the platform's Beijing clock.
    expect(events.find((event) => event.location === '浦东')).toMatchObject({ time: '2026-07-22T03:32:00+08:00',
      description: 'Released by customs, the parcel has left the airport', stage: 'in_transit' });
    // The rows in China and the line's own rows are on the platform's Beijing clock; the ones abroad keep their wall clocks.
    expect(events.slice(0, 7).every((event) => event.local_time && !event.time)).toBe(true);
    expect(events.slice(7).every((event) => event.time?.endsWith('+08:00') && !event.local_time)).toBe(true);
    expect(events.find((event) => event.location === 'YIWU, ZHEJIANG')).toMatchObject({ time: '2026-07-21T19:47:55+08:00' });
    expect(events.slice(-5)).toEqual([
      expect.objectContaining({ time: '2026-07-18T20:42:06+08:00', description: 'Goods leave the operation center', location: '深圳',
        provider_code: 'SHIPMENT', stage: 'in_transit' }),
      expect.objectContaining({ time: '2026-07-18T17:17:01+08:00', description: 'Arrived at the delivery point', provider_code: 'ARRIVAL',
        stage: 'accepted' }),
      expect.objectContaining({ time: '2026-07-15T10:15:58+08:00', description: 'Shipment information received', stage: 'registered' }),
      expect.objectContaining({ time: '2026-07-15T10:15:57+08:00', description: 'Carrier received the shipment', stage: 'registered' }),
      expect.objectContaining({ time: '2026-07-14T16:11:46+08:00', description: 'The electronic information of the goods has been received',
        stage: 'registered' }),
    ]);
  });

  it('names the recipient and who signed, and never the shipper, the account or the reference', () => {
    const reply = fixture('delivered');
    const [record] = reply[0].data;
    Object.assign(record, {
      consignee_name: 'Synthetic Recipient', consignee_address: '1 Synthetic Street', consignee_postcode: '00000', shipper_name: 'Synthetic Shipper',
      customer_code: 'SYNTHCUSTOMER', referenceNumber: 'WO111111111111111111', business_seqinvoicecode: 'SYNTHINVOICE1',
      trackSignperson: 'Synthetic Signer', signature_image: 'https://example.invalid/signature.png',
      delivery_receipt_picture: 'https://example.invalid/receipt.png',
    });
    for (const detail of record.trackDetails) Object.assign(detail, { track_signperson: 'Synthetic Signer', track_zippost: '00000' });
    const result = parseShengtuTrack(reply, NUMBER, READ_AT)!;
    expect(result.events).toHaveLength(17);
    expect(result).toMatchObject({ receiver_name: 'Synthetic Recipient', receiver_address: '1 Synthetic Street, 00000', signed_by: 'Synthetic Signer' });
    expect(JSON.stringify(result)).not.toMatch(/Synthetic Shipper|SYNTH|WO1111|example\.invalid/);
  });

  it('takes a bracketed place and drops the kind before an English wording', () => {
    expect(splitShengtuRow('在途 - 【Princess Royal Parcel Hub,GB】Shipment in transit. Thanks for your waiting.', '伦敦'))
      .toEqual({ content: 'Shipment in transit. Thanks for your waiting.', location: 'Princess Royal Parcel Hub, GB' });
    expect(splitShengtuRow('签收 - Your express has been delivered', '伦敦')).toEqual({ content: 'Your express has been delivered', location: '伦敦' });
    expect(splitShengtuRow('在途 - 包裹报清关：清关开始', '伦敦')).toEqual({ content: '在途 - 包裹报清关：清关开始', location: '伦敦' });
    expect(splitShengtuRow('海关放行 - 海关已放行，包裹已从【浦东】机场出发', ''))
      .toEqual({ content: '海关放行 - 海关已放行，包裹已从机场出发', location: '浦东' });
    expect(splitShengtuRow('Goods leave the operation center', '深圳')).toEqual({ content: 'Goods leave the operation center', location: '深圳' });
  });

  it('reads the line’s rows and those in China on the platform’s clock, and those abroad on their wall clocks', () => {
    expect(shengtuClock(row('Goods leave the operation center', '深圳', 'SHIPMENT'))).toBe('platform');
    expect(shengtuClock(row('The electronic information of the goods has been received'))).toBe('platform');
    expect(shengtuClock(row('Shipment arrived at facility', 'YIWU, ZHEJIANG'))).toBe('platform');
    expect(shengtuClock(row('在途 - 【Ilkley DO,GB】Out for delivery', '伦敦'))).toBe('wall');
  });

  it('reads the no-row answer for an unknown number, which the page settles as not found', async () => {
    expect(parseShengtuTrack(fixture('no-track'), UNKNOWN, READ_AT)).toBeNull();
    const fetcher = vi.fn<typeof fetch>().mockResolvedValueOnce(json(fixture('no-track'))).mockResolvedValueOnce(html(page('page-unknown')));
    await expect(adapter(environment(fetcher)).track({ number: UNKNOWN })).rejects.toMatchObject({ kind: 'not_found' });
    expect(fetcher.mock.calls[1]![0]).toEqual(new URL(`${SHENGTU_ORIGIN}/trackIndex.htm`));
    expect(fetcher.mock.calls[1]![1]).toMatchObject({ method: 'POST' });
    expect(() => parseShengtuPage(page('page-unknown'), UNKNOWN, READ_AT)).toThrow(expect.objectContaining({ kind: 'not_found' }));
  });

  it('recognizes by the same lookup', async () => {
    const unknown = vi.fn<typeof fetch>().mockResolvedValueOnce(json(fixture('no-track'))).mockResolvedValueOnce(html(page('page-unknown')));
    await expect(adapter(environment(unknown)).recognize!(UNKNOWN)).resolves.toEqual({ known: false });
    const known = vi.fn<typeof fetch>().mockResolvedValue(json(fixture('delivered')));
    await expect(adapter(environment(known)).recognize!(NUMBER)).resolves.toMatchObject({ known: true });
  });

  it('refuses a number the tracker cannot be asked for without a request', async () => {
    const fetcher = vi.fn<typeof fetch>();
    for (const number of ['ST', `${NUMBER},${UNKNOWN}`]) {
      await expect(adapter(environment(fetcher)).track({ number }), number).rejects.toMatchObject({ kind: 'invalid_input' });
    }
    expect(fetcher).not.toHaveBeenCalled();
  });

  it('reads a block page, a redirect, a changed reply and a 429 as failures, never as not found', async () => {
    const track = (response: Response) => adapter(environment(vi.fn<typeof fetch>().mockResolvedValue(response))).track({ number: NUMBER });
    await expect(track(html('<html><head><title>验证码</title></head><body>aliyun_waf</body></html>'))).rejects.toMatchObject({ kind: 'challenge' });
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
    expect(statusMapAnswer({ carrier: 'shengtu', description: 'Customs clearance started' })).toEqual({ kind: 'mapped', stage: 'customs' });
    expect(statusMapAnswer({ carrier: 'shengtu', description: 'Out for delivery' })).toEqual({ kind: 'mapped', stage: 'out_for_delivery' });
  });
});
