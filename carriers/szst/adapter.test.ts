import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { carrierIdFromName } from '../../core/catalog/hints.js';
import { statusMapAnswer } from '../../core/catalog/statusMaps.js';
import { detectCarrierMatch } from '../../core/detection/index.js';
import { normalizeStatusWording } from '../../core/status/statusMap.js';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { adapter, SzstTracker } from './adapter.js';
import { parseSzstPage, parseSzstTrack, repeatsSzstRow, splitSzstRow, SZST_ORIGIN } from './parser.js';
import { statusMap } from './status.js';
import statuses from './statuses.json' with { type: 'json' };

// The public sample in numbers.json, which the fixture answers, and an unused number in SZST's layout.
const NUMBER = 'SZST0000058285CN';
const UNKNOWN = 'SZST0000000000CN';
// The lookup's moment, after the fixture's newest row.
const READ_AT = Date.parse('2026-11-30T00:00:00Z');
type Reply = ReturnType<typeof JSON.parse>;
const fixture = (name: string): Reply => JSON.parse(readFileSync(new URL(`./fixtures/${name}.json`, import.meta.url), 'utf8'));
const page = (name: string) => readFileSync(new URL(`./fixtures/${name}.html`, import.meta.url), 'utf8');
const json = (body: unknown) => new Response(JSON.stringify(body), { headers: { 'Content-Type': 'text/html;charset=UTF-8' } });
const html = (body: string, init: ResponseInit = {}) => new Response(body, { status: 200, headers: { 'Content-Type': 'text/html;charset=utf-8' }, ...init });
const environment = (fetcher: typeof fetch) => ({ fetcher, recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });

describe('SZST numbers', () => {
  it('takes the forwarder’s names', () => {
    for (const name of ['SZST', 'Sizheng Shuntu', '四正顺途', '深圳市四正顺途国际物流有限公司']) {
      expect(carrierIdFromName(name), name).toBe('szst');
    }
  });

  it('offers its layout with low confidence', () => {
    expect(detectCarrierMatch(NUMBER)).toMatchObject({ carrier: 'unknown', confidence: 'low', candidates: ['szst'] });
    expect(detectCarrierMatch('SZST000005828CN')).not.toMatchObject({ candidates: expect.arrayContaining(['szst']) });
  });
});

describe('SZST tracking adapter', () => {
  it('asks its Hualei tracker by its address over plain HTTP', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(json(fixture('delivered')));
    await expect(new SzstTracker({ fetcher, recorder: NOOP_RECORDER }).fetch(` ${NUMBER.toLowerCase()} `))
      .resolves.toMatchObject({ current_stage: 'delivered', destination_country: 'DE' });
    const [url, init] = fetcher.mock.calls[0]!;
    expect(String(url)).toBe(`http://111.230.100.99:8082/selectTrack.htm?documentCode=${NUMBER}`);
    expect(SZST_ORIGIN).toBe('http://111.230.100.99:8082');
    expect(init).toMatchObject({ method: 'GET', redirect: 'manual', signal: expect.any(AbortSignal) });
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(adapter(environment(fetcher))).toMatchObject({ id: 'szst', recordsSteps: true, steps: ['direct', 'retry'] });
  });

  it('reads a parcel DHL delivered in Germany, each scan once, on the platform’s clock', () => {
    const result = parseSzstTrack(fixture('delivered'), NUMBER, READ_AT)!;
    expect(result).toMatchObject({
      status: 'delivered', current_stage: 'delivered', current_stage_source: 'carrier_map',
      last_status_text: 'The shipment has been successfully delivered', last_update: '2026-04-14T16:14:36+08:00',
      service_name: 'Standard-Europe General Goods', destination_country: 'DE',
    });
    // DHL's scans are copied without its number: no hand-off.
    expect(result).not.toHaveProperty('delivery_carrier');
    expect(result).not.toHaveProperty('delivery_tracking_number');
    const events = result.events!;
    // Thirty-six rows: the scans written twice, with or without the partner's kind of event or a comma, count once.
    expect(events).toHaveLength(22);
    expect(new Set(events.map((event) => `${event.time} ${event.description}`)).size).toBe(22);
    expect(events.filter((event) => /^(?:InTransit|Delivered|DeliveryReady|DeliveryTried|DataReceived)\b/.test(event.description!))).toEqual([]);
    expect(events.every((event) => event.time?.endsWith('+08:00') && !event.local_time)).toBe(true);
    expect(events.slice(0, 5)).toEqual([
      expect.objectContaining({ time: '2026-04-14T16:14:36+08:00', description: 'The shipment has been successfully delivered', stage: 'delivered' }),
      expect.objectContaining({ time: '2026-04-10T16:42:16+08:00', stage: 'ready_for_pickup' }),
      expect.objectContaining({ time: '2026-04-09T21:59:58+08:00', stage: 'in_transit',
        description: 'The shipment is being brought to Filiale for pick-up. The earliest time when it can be picked up can be found on the notification card.' }),
      expect.objectContaining({ time: '2026-04-09T19:31:55+08:00', stage: 'failed_attempt' }),
      expect.objectContaining({ time: '2026-04-09T14:08:28+08:00', description: 'The shipment has been loaded onto the delivery vehicle.',
        stage: 'out_for_delivery' }),
    ]);
    expect(events.filter((event) => event.location === 'BE' || event.location === 'CN').map((event) => event.description)).toEqual([
      'Custom clearance completed', 'Parcel arrives at Airport Parcel Arrival', 'Parcel is leaving Airport, Parcel Leaving Port',
    ]);
    // The line-haul's role is no place.
    expect(events.find((event) => event.description === 'Parcel departure in Transit Facility, Parcel Departure')).not.toHaveProperty('location');
    expect(events.slice(-3)).toEqual([
      expect.objectContaining({ time: '2026-03-25T17:54:21+08:00', description: 'Goods leave the operation center', location: '深圳',
        provider_code: 'SHIPMENT', stage: 'in_transit' }),
      expect.objectContaining({ time: '2026-03-25T14:03:38+08:00', description: 'Arrived at the receiving point', provider_code: 'ARRIVAL',
        stage: 'accepted' }),
      expect.objectContaining({ time: '2026-03-23T16:27:20+08:00', description: 'Parcel Data Received', stage: 'registered' }),
    ]);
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
    const result = parseSzstTrack(reply, NUMBER, READ_AT)!;
    expect(result.events).toHaveLength(22);
    expect(result).toMatchObject({ receiver_name: 'Synthetic Recipient', receiver_address: '1 Synthetic Street, 00000', signed_by: 'Synthetic Signer' });
    expect(JSON.stringify(result)).not.toMatch(/Synthetic Shipper|SYNTH|WO1111|example\.invalid/);
  });

  it('drops the partner’s kind of event and the line-haul’s role', () => {
    expect(splitSzstRow('InTransit,  Parcel departure in Shenzhen Sorting Centre.', 'Shenzhen'))
      .toEqual({ content: 'Parcel departure in Shenzhen Sorting Centre.', location: 'Shenzhen' });
    expect(splitSzstRow('Delivered The shipment has been successfully delivered', '')).toEqual({ content: 'The shipment has been successfully delivered', location: '' });
    expect(splitSzstRow('DeliveryReady The shipment is available for pick-up from the retail outlet as of now.', '').content)
      .toBe('The shipment is available for pick-up from the retail outlet as of now.');
    expect(splitSzstRow('Parcel departure in Transit Facility, Parcel Departure', 'Linehaul Agent').location).toBe('');
    // A wording that starts with a kind's word stays whole.
    expect(splitSzstRow('Delivered, Door/Yard.', 'Austin, TX')).toEqual({ content: 'Delivered, Door/Yard.', location: 'Austin, TX' });
    expect(splitSzstRow('InTransit', '').content).toBe('InTransit');
  });

  it('folds a scan written again without its comma', () => {
    expect(repeatsSzstRow('Parcel is leaving Airport Parcel Leaving Port', 'Parcel is leaving Airport, Parcel Leaving Port')).toBe(true);
    expect(repeatsSzstRow('Parcel arrives at Airport, Parcel Arrival', 'Parcel arrives at Airport Parcel Arrival')).toBe(true);
    expect(repeatsSzstRow('Parcel arrives at Airport, Parcel Arrival', 'Parcel is leaving Airport, Parcel Leaving Port')).toBe(false);
    expect(repeatsSzstRow('Customs declaration completed', 'Customs declaration completed')).toBe(false);
  });

  it('reads the no-row answer for an unknown number, which the page settles as not found', async () => {
    expect(parseSzstTrack(fixture('no-track'), UNKNOWN, READ_AT)).toBeNull();
    const fetcher = vi.fn<typeof fetch>().mockResolvedValueOnce(json(fixture('no-track'))).mockResolvedValueOnce(html(page('page-unknown')));
    await expect(adapter(environment(fetcher)).track({ number: UNKNOWN })).rejects.toMatchObject({ kind: 'not_found' });
    expect(fetcher.mock.calls[1]![0]).toEqual(new URL(`${SZST_ORIGIN}/trackIndex.htm`));
    expect(fetcher.mock.calls[1]![1]).toMatchObject({ method: 'POST' });
    expect(() => parseSzstPage(page('page-unknown'), UNKNOWN, READ_AT)).toThrow(expect.objectContaining({ kind: 'not_found' }));
  });

  it('recognizes by the same lookup', async () => {
    const unknown = vi.fn<typeof fetch>().mockResolvedValueOnce(json(fixture('no-track'))).mockResolvedValueOnce(html(page('page-unknown')));
    await expect(adapter(environment(unknown)).recognize!(UNKNOWN)).resolves.toEqual({ known: false });
    const known = vi.fn<typeof fetch>().mockResolvedValue(json(fixture('delivered')));
    await expect(adapter(environment(known)).recognize!(NUMBER)).resolves.toMatchObject({ known: true });
  });

  it('refuses a number the tracker cannot be asked for without a request', async () => {
    const fetcher = vi.fn<typeof fetch>();
    for (const number of ['SZ', `${NUMBER},${UNKNOWN}`]) {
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
    expect(statusMapAnswer({ carrier: 'szst', description: 'The shipment is available for pick-up from the retail outlet as of now.' }))
      .toEqual({ kind: 'mapped', stage: 'ready_for_pickup' });
  });
});
