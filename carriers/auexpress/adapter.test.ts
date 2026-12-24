import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { carrierIdFromName } from '../../core/catalog/hints.js';
import { detectCarrierMatch } from '../../core/detection/index.js';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { viewerText } from '../../testing/viewerText.js';
import { adapter, AUEXPRESS_SITE, auExpressLookup, AuExpressTracker, normalizeAuExpressNumber, parseAuExpressReply } from './adapter.js';

const fixture = (name: string) => readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8');
const found = fixture('found.json');
const missing = fixture('not-found.json');
const missingOther = fixture('not-found-other.json');
const NUMBER = 'ZH10000000001';
const json = (body: string, status = 200) => () => new Response(body, { status, headers: { 'Content-Type': 'application/json' } });
const environment = (fetcher: typeof fetch) => ({ fetcher, recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });
const answer = (fields: Record<string, unknown>) => JSON.stringify({ Code: 0, OrderId: NUMBER, Warning: '', TransferOrderId: '',
  Reference: '', TrackList: [], ReturnResult: 'Success', Message: '', ...fields });
const row = (StatusTime: string, StatusDetail: string, Location = '') => ({ StatusTime, Location, id_OrderStatus: 2, StatusDetail });

describe('AuExpress replies', () => {
  it('reads the rows newest first on their wall clocks, a link by its text', () => {
    const result = parseAuExpressReply(found, NUMBER.toLowerCase());
    expect(result.events!.map(({ local_time, description, location }) => [local_time, description, location ?? null])).toEqual([
      ['2026-03-11T14:20:00', 'Delivered', 'Shanghai'],
      ['2026-03-09T10:05:00', 'Handed over to the domestic courier', 'Shanghai'],
      ['2026-03-04T22:10:00', 'Departed from Sydney', 'Sydney Process Center'],
      ['2026-03-02T09:30:00', 'Shipment information received', 'Sydney Process Center'],
    ]);
    expect(result).toMatchObject({ status: 'delivered', current_stage: 'delivered', last_status_text: 'Delivered', last_update: null,
      last_update_local: '2026-03-11T14:20:00', expected_delivery: null });
    expect(result.events!.every((event) => event.time === undefined)).toBe(true);
  });

  it('reads the service, the origin’s country and the domestic courier’s number, and leaves out what is empty', () => {
    expect(parseAuExpressReply(found, NUMBER)).toMatchObject({ origin_country: 'AU', service_name: 'Express', delivery_tracking_number: 'TR1000000001' });
    const rows = [row('2026-03-04 22:10:00', 'Departed from Sydney')];
    // A parcel asked by its transfer number has no other.
    for (const fields of [{ Origin: '', ShipmentMethod: null }, { OrderId: 'ZH10000000002', TransferOrderId: NUMBER }, { TransferOrderId: NUMBER }]) {
      const result = parseAuExpressReply(answer({ TrackList: rows, ...fields }), NUMBER);
      for (const name of ['origin_country', 'service_name', 'delivery_tracking_number']) expect(result, name).not.toHaveProperty(name);
    }
  });

  it('reads the town, China Post with its number, and whom China Post’s sentences name', () => {
    const fields = { Destination: '广东省-示例市', TransferVendor: '中国邮政', TransferOrderId: '1000000000001' };
    const round = row('2026-03-11 08:00:00', '快件正在派送中，请耐心等待，保持电话畅通，准备签收，如有疑问请电联快递员【张示例，电话:13800000000】', '示例市示例揽投部');
    const delivered = parseAuExpressReply(answer({ ...fields, TrackList: [round,
      row('2026-03-11 14:20:00', '您的快件已妥收【本人签收，李示例】，如有疑问请电联快递员【张示例，电话:13800000000】', '示例市示例揽投部')] }), NUMBER);
    expect(delivered).toMatchObject({ current_stage: 'delivered', receiver_address: '广东省-示例市', destination_country: 'CN',
      delivery_carrier: 'china-post', delivery_tracking_number: '1000000000001', signed_by: '李示例', courier_name: '张示例', courier_phone: '13800000000' });
    for (const hidden of ['李示例', '张示例', '13800000000', '广东省-示例市']) expect(viewerText(delivered), hidden).not.toContain(hidden);
    const waiting = parseAuExpressReply(answer({ ...fields, TrackList: [round,
      row('2026-03-11 14:20:00', '您的快件已派送至【示例便民服务站】，自提点电话:13900000000，请您凭取件码领取快件', '示例市示例揽投部')] }), NUMBER);
    expect(waiting).toMatchObject({ current_stage: 'ready_for_pickup', pickup_point: '示例便民服务站' });
    expect(waiting).not.toHaveProperty('signed_by');
  });

  it('names a partner only for China Post with a number of its own, and a country only for a town in China', () => {
    const rows = [row('2026-03-04 22:10:00', 'Departed from Sydney')];
    expect(parseAuExpressReply(answer({ TrackList: rows, TransferVendor: '中国邮政' }), NUMBER)).not.toHaveProperty('delivery_carrier');
    const other = parseAuExpressReply(answer({ TrackList: rows, TransferVendor: '示例快递', TransferOrderId: 'TR1000000001', Destination: 'Sample Town' }), NUMBER);
    expect(other).toMatchObject({ delivery_tracking_number: 'TR1000000001', receiver_address: 'Sample Town' });
    for (const name of ['delivery_carrier', 'destination_country']) expect(other, name).not.toHaveProperty(name);
    expect(parseAuExpressReply(answer({ TrackList: rows, Destination: '-' }), NUMBER)).not.toHaveProperty('receiver_address');
  });

  it('stages a shipment by its rows, and takes a reply naming the number as its transfer number', () => {
    const rows = [row('2026-03-04 22:10:00', 'Departed from Sydney'), row('2026-03-05 08:00', 'Out for delivery', 'Shanghai')];
    expect(parseAuExpressReply(answer({ TrackList: rows }), NUMBER))
      .toMatchObject({ status: 'out_for_delivery', current_stage: 'out_for_delivery', last_update_local: '2026-03-05T08:00:00' });
    expect(parseAuExpressReply(answer({ OrderId: 'ZH10000000002', TransferOrderId: NUMBER, TrackList: rows }), NUMBER).events).toHaveLength(2);
  });

  it('reads both answers for a number the firm does not hold as not found', () => {
    expect(() => parseAuExpressReply(missing, 'ZH00000000001', 400)).toThrow(expect.objectContaining({ kind: 'not_found' }));
    expect(() => parseAuExpressReply(missingOther, NUMBER)).toThrow(expect.objectContaining({ kind: 'not_found' }));
    expect(() => parseAuExpressReply(answer({ OrderId: '', TrackList: [row('2026-12-04 08:46:06', '运单不存在', '中国处理中心')] }), NUMBER))
      .toThrow(expect.objectContaining({ kind: 'not_found' }));
  });

  it('reads failures, other numbers and unnamed shipments as inconclusive', () => {
    const rows = [row('2026-03-04 22:10:00', 'Departed from Sydney')];
    for (const [body, status] of [
      [missing, 400],
      [answer({ Code: 1, Warning: 'Shipment Order does not exist.', TrackList: rows }), 400],
      [answer({ Code: 2, Warning: 'Server busy' }), 200],
      [answer({ OrderId: 'ZH10000000002', TrackList: rows }), 200],
      [answer({ TrackList: rows }), 400],
      [answer({ OrderId: '', TrackList: rows }), 200],
      [answer({ OrderId: '' }), 200],
    ] as const) {
      expect(() => parseAuExpressReply(body, NUMBER, status), body).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    }
  });

  it('reads a shipment without rows as without history, and other replies as schema errors', () => {
    expect(() => parseAuExpressReply(answer({}), NUMBER)).toThrow(expect.objectContaining({ name: 'NoHistoryError' }));
    for (const body of ['<html></html>', '{}', JSON.stringify({ Code: '0' }), answer({ TrackList: {} }), answer({ TrackList: ['x'] }),
      answer({ TrackList: [row('soon', 'Delivered')] }), answer({ TrackList: [row('2026-02-30 10:00:00', 'Delivered')] })]) {
      expect(() => parseAuExpressReply(body, NUMBER), body).toThrow(expect.objectContaining({ kind: 'schema' }));
    }
  });

  it('takes 5 to 40 letters, digits and hyphens with a digit', () => {
    expect(normalizeAuExpressNumber(` ${NUMBER.toLowerCase()} `)).toBe(NUMBER);
    for (const other of ['ZH12', 'AUEXPRESS', `${NUMBER},${NUMBER}`, '1'.repeat(41)]) {
      expect(() => normalizeAuExpressNumber(other), other).toThrow(expect.objectContaining({ kind: 'invalid_input' }));
    }
  });

  it('takes the firm’s names and claims no shape', () => {
    for (const name of ['AuExpress', '澳邮', '澳邮物流', 'AuExpress International Cargo', '澳邮中国快运']) expect(carrierIdFromName(name), name).toBe('auexpress');
    expect(detectCarrierMatch(NUMBER).candidates ?? []).not.toContain('auexpress');
  });
});

describe('AuExpress tracker', () => {
  const tracker = (reply: () => Response) => {
    const fetcher = vi.fn<typeof fetch>(async (url, init) => {
      const headers = new Headers(init?.headers);
      expect([String(url), headers.get('origin'), headers.get('content-type')]).toEqual([auExpressLookup(NUMBER), AUEXPRESS_SITE, 'application/json']);
      return reply();
    });
    return { fetcher, tracker: new AuExpressTracker({ fetcher, recorder: NOOP_RECORDER }) };
  };

  it('asks the service the page asks and reads its answers', async () => {
    expect(auExpressLookup(NUMBER)).toBe(`https://aueapi.aws-api-gateway.auexpress.cn/api/ShipmentOrderTrack/EN?OrderId=${NUMBER}`);
    await expect(tracker(json(found)).tracker.fetch(NUMBER)).resolves.toMatchObject({ status: 'delivered' });
    await expect(tracker(json(missing.replace('ZH00000000001', NUMBER), 400)).tracker.fetch(NUMBER)).rejects.toMatchObject({ kind: 'not_found' });
    await expect(tracker(json(missingOther)).tracker.fetch(NUMBER)).rejects.toMatchObject({ kind: 'not_found' });
    const { fetcher } = tracker(json(missingOther));
    await expect(adapter(environment(fetcher)).recognize!(NUMBER)).resolves.toEqual({ known: false });
  });

  it('reads blocked, limited and moved answers', async () => {
    await expect(tracker(json('<html><title>Just a moment...</title></html>', 403)).tracker.fetch(NUMBER)).rejects.toMatchObject({ kind: 'challenge' });
    await expect(tracker(json('{}', 429)).tracker.fetch(NUMBER)).rejects.toMatchObject({ kind: 'rate_limited' });
    await expect(tracker(json('{"message":"Bad Request"}', 400)).tracker.fetch(NUMBER)).rejects.toMatchObject({ kind: 'transport' });
    await expect(tracker(json('<html></html>', 404)).tracker.fetch(NUMBER)).rejects.toMatchObject({ kind: 'transport' });
  });
});
