import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { viewerText } from '../../testing/viewerText.js';
import { ANNTO_CAPTCHA, ANNTO_PAGE, anntoLookup, AnntoTracker, normalizeAnntoNumber, parseAnntoReply } from './adapter.js';

const fixture = (name: string) => readFileSync(new URL(`./fixtures/${name}`, import.meta.url));
const found = fixture('found.json').toString('utf8');
const missing = fixture('not-found.json').toString('utf8');
const WAYBILL = 'AN1000000001';
const ORDER = 'OM1000000001';
const asks = JSON.stringify({ code: '2', msg: '请输入验证码', data: null });
const reply = (...data: unknown[]) => JSON.stringify({ code: '0', msg: 'Success', data });
const rows = (...trackings: unknown[]) => ({ customerOrderNo: ORDER, waybills: [{ expressNo: WAYBILL, orderStatus: '运输中', trackings }] });

describe('ANNTO replies', () => {
  it('reads the waybill the number names, newest first, once each', () => {
    const result = parseAnntoReply(found, ` ${WAYBILL.toLowerCase()} `);
    expect(result.events!.map(({ local_time, description, stage }) => [local_time, description, stage])).toEqual([
      ['2026-03-03T15:22:00', '您的订单已签收，感谢使用安得智联', 'delivered'],
      ['2026-03-03T08:05:30', '您的订单正在派送中', 'out_for_delivery'],
      ['2026-03-02T21:40:00', '运输中', 'in_transit'],
      ['2026-03-02T14:10:00', '您的订单已出库', 'accepted'],
      ['2026-03-02T09:15:00', '订单已接收', 'registered'],
    ]);
    expect(result).toMatchObject({ status: 'delivered', current_stage: 'delivered', last_status_text: '已签收', last_update: null,
      last_update_local: '2026-03-03T15:22:00', expected_delivery: null });
    expect(JSON.stringify(result)).not.toMatch(/longitude|121/);
  });

  it('reads every waybill of the order the number names, or of every related order', () => {
    const order = parseAnntoReply(found, ORDER);
    expect(order.events!.map(({ local_time }) => local_time)).toEqual(['2026-03-03T15:22:00', '2026-03-03T11:00:00',
      '2026-03-03T08:05:30', '2026-03-02T21:40:00', '2026-03-02T14:10:00', '2026-03-02T09:15:00']);
    expect(order).toMatchObject({ status: 'delivered', last_status_text: '您的订单已签收，感谢使用安得智联' });
    expect(parseAnntoReply(found, 'OM1000000009').events).toEqual([{ local_time: '2026-03-01T10:00:00', description: '订单已接收',
      provider_code: 'ORDER', stage: 'registered', stage_source: 'carrier_map' }]);
    expect(parseAnntoReply(found, 'ZZ1000000001').events).toHaveLength(7);
    // A row without a remark or description takes the heading the page draws for its stage.
    expect(parseAnntoReply(reply(rows({ stage: 'DISPATCH', acceptTime: '2026-03-03 10:00', remark: '' })), WAYBILL).events)
      .toEqual([{ local_time: '2026-03-03T10:00:00', description: '排车调度', provider_code: 'DISPATCH', stage: 'in_transit', stage_source: 'carrier_map' }]);
  });

  it('reads the public customer order number as the order of its one waybill', () => {
    const result = parseAnntoReply(fixture('public-order.json').toString('utf8'), '15024859');
    expect(result).toMatchObject({ status: 'delivered', current_stage: 'delivered', last_status_text: '签收',
      last_update: null, last_update_local: '2026-11-01T18:55:43', delivery_carrier: 'yto', delivery_tracking_number: 'YT0722091818199' });
    expect(result.events!.map(({ local_time, provider_code, stage }) => [local_time, provider_code, stage]))
      .toEqual([['2026-11-01T18:55:43', 'SIGN', 'delivered']]);
    expect(result.events![0]!.description).toMatch(/^您的快件已领取/);
    // Of the two phones its sentence gives, the station's stays in the sentence.
    const phone = /快递员:(\d{11})/.exec(result.events![0]!.description!)![1]!;
    expect(result).toMatchObject({ pickup_point: '北祝村公共服务站', courier_phone: phone });
    expect(viewerText(result)).not.toContain(phone);
  });

  it("names who has the parcel from one waybill's remarks, never from those of several parcels", () => {
    const signed = { stage: 'SIGN', acceptTime: '2026-03-03 15:22:00', remark: '您的订单已签收，签收人：示例甲' };
    const round = { stage: 'DISTRIBUTING', acceptTime: '2026-03-03 08:05:30', remark: '您的订单正在派送中，派送员：示例乙（13800000000）' };
    const waybill = (expressNo: string) => ({ expressNo, orderStatus: '已签收', trackings: [signed, round] });
    const one = parseAnntoReply(reply({ customerOrderNo: ORDER, waybills: [waybill(WAYBILL)] }), ORDER);
    expect(one).toMatchObject({ signed_by: '示例甲', courier_name: '示例乙', courier_phone: '13800000000' });
    expect(viewerText(one)).not.toMatch(/示例甲|示例乙|13800000000/);
    const orders = [{ customerOrderNo: ORDER, trackings: [signed, round] }, { customerOrderNo: 'OM1000000002', trackings: [round] }];
    for (const several of [parseAnntoReply(reply({ customerOrderNo: ORDER, waybills: [waybill(WAYBILL), waybill('AN1000000002')] }), ORDER),
      parseAnntoReply(reply(...orders), 'ZZ1000000001')]) {
      for (const field of ['signed_by', 'courier_name', 'courier_phone']) expect(several).not.toHaveProperty(field);
    }
  });

  it('names the courier of the only waybill, when it is another one with a number of its own', () => {
    const waybill = (expressNo: string, expressName: string) => ({ expressNo, expressName, orderStatus: '运输中', trackings: [{ stage: 'TRANSPORT', acceptTime: '2026-03-03 10:00:00', remark: '运输中' }] });
    const order = (...waybills: unknown[]) => parseAnntoReply(reply({ customerOrderNo: ORDER, waybills }), ORDER);
    const parcel = waybill('YT0000000000001', '圆通速递');
    expect(order(parcel)).toMatchObject({ delivery_carrier: 'yto', delivery_tracking_number: 'YT0000000000001' });
    for (const waybills of [[parcel, waybill('AN1000000002', '')], [waybill('AN1000000001', '安得智联')], [waybill('X1', '圆通速递')]]) {
      expect(order(...waybills)).not.toHaveProperty('delivery_carrier');
    }
  });

  it('reads the unknown answer, a request for a picture code and errors as the page does', () => {
    expect(() => parseAnntoReply(missing, WAYBILL)).toThrow(expect.objectContaining({ kind: 'not_found' }));
    expect(() => parseAnntoReply(asks, WAYBILL)).toThrow(expect.objectContaining({ kind: 'challenge' }));
    expect(() => parseAnntoReply(JSON.stringify({ code: '010000', msg: '验证码错误' }), WAYBILL)).toThrow(expect.objectContaining({ kind: 'challenge' }));
    expect(() => parseAnntoReply(JSON.stringify({ code: '010000', msg: '系统繁忙' }), WAYBILL)).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    expect(() => parseAnntoReply(reply({ customerOrderNo: ORDER, waybills: [{ expressNo: WAYBILL, trackings: [] }] }), WAYBILL))
      .toThrow(expect.objectContaining({ name: 'NoHistoryError' }));
    for (const body of ['<html></html>', '{}', JSON.stringify({ code: '0', data: {} }), reply('x'), reply({ waybills: ['x'] }),
      reply(rows('x')), reply(rows({ stage: 'SIGN', acceptTime: '2026-02-30 10:00:00', remark: '已签收' })),
      reply(rows({ stage: 'SIGN', acceptTime: '2026-03-03', remark: '已签收' })), reply({ customerOrderNo: ORDER, trackings: {} })]) {
      expect(() => parseAnntoReply(body, WAYBILL), body).toThrow(expect.objectContaining({ kind: 'schema' }));
    }
  });

  it('takes 6 to 40 letters, digits and dashes with a digit', () => {
    expect(normalizeAnntoNumber(` ${WAYBILL} `)).toBe(WAYBILL);
    for (const other of ['AN123', 'ANNTOORDER', `${WAYBILL},${ORDER}`, 'AN 1000000001', '1'.repeat(41)]) {
      expect(() => normalizeAnntoNumber(other), other).toThrow(expect.objectContaining({ kind: 'invalid_input' }));
    }
  });
});

describe('ANNTO tracker', () => {
  const picture = fixture('captcha-YNYV.jpg');
  const issued = (messageId: string) => JSON.stringify({ code: '0', msg: 'Success',
    data: { messageId, picture: `data:image/jpg;base64,${picture.toString('base64')}` } });
  const site = (answers: (() => string)[]) => {
    let pictures = 0;
    return vi.fn<typeof fetch>(async (url, init) => {
      expect(new Headers(init?.headers).get('referer')).toBe(ANNTO_PAGE);
      if (String(url) === ANNTO_CAPTCHA) return new Response(issued(`0000000${++pictures}-aaaa-bbbb-cccc-dddddddddddd`));
      return new Response(answers.shift()!(), { headers: { 'Content-Type': 'application/json;charset=utf-8' } });
    });
  };
  const tracker = (fetcher: typeof fetch, readings: string[] = []) => {
    const solveCaptcha = vi.fn(async (image: Uint8Array) => {
      expect(Buffer.from(image).equals(picture)).toBe(true);
      return readings.shift() ?? 'aaaa';
    });
    return { solveCaptcha, tracker: new AnntoTracker({ fetcher, recorder: NOOP_RECORDER, solveCaptcha }) };
  };

  it('asks the query without a picture, and reads a picture only when the query asks one', async () => {
    const direct = site([() => found]);
    await expect(tracker(direct).tracker.fetch(WAYBILL)).resolves.toMatchObject({ status: 'delivered' });
    expect(direct.mock.calls.map(([url]) => String(url))).toEqual([anntoLookup(WAYBILL)]);

    const coded = site([() => asks, () => asks, () => found]);
    const run = tracker(coded, ['ynyv', 'yn-v', 'ajxm']);
    await expect(run.tracker.fetch(WAYBILL)).resolves.toMatchObject({ status: 'delivered' });
    expect(run.solveCaptcha).toHaveBeenCalledTimes(3);
    expect(coded.mock.calls.map(([url]) => String(url))).toEqual([anntoLookup(WAYBILL), ANNTO_CAPTCHA,
      anntoLookup(WAYBILL, '00000001-aaaa-bbbb-cccc-dddddddddddd', 'YNYV'), ANNTO_CAPTCHA, ANNTO_CAPTCHA,
      anntoLookup(WAYBILL, '00000003-aaaa-bbbb-cccc-dddddddddddd', 'AJXM')]);

    const spent = site(Array.from({ length: 5 }, () => () => asks));
    await expect(tracker(spent).tracker.fetch(WAYBILL)).rejects.toMatchObject({ kind: 'challenge' });
    expect(spent).toHaveBeenCalledTimes(9);
  });

  it('reads blocked, limited and moved answers', async () => {
    await expect(tracker(site([() => '<html></html>'])).tracker.fetch(WAYBILL)).rejects.toMatchObject({ kind: 'schema' });
    for (const [status, kind] of [[403, 'challenge'], [429, 'rate_limited'], [404, 'transport']] as const) {
      const answer = vi.fn<typeof fetch>(async () => new Response('', { status }));
      await expect(tracker(answer).tracker.fetch(WAYBILL), String(status)).rejects.toMatchObject({ kind });
    }
  });
});
