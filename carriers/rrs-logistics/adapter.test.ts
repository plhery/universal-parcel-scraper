import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { viewerText } from '../../testing/viewerText.js';
import { normalizeRrsNumber, parseRrsReply, RRS_CAPTCHA, RRS_LOOKUP, RRS_PAGE, rrsRequest, RrsLogisticsTracker } from './adapter.js';

const fixture = (name: string) => readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8');
const found = fixture('found.json');
const missing = fixture('not-found.json');
const unknown = fixture('unknown-number.json');
const refused = fixture('refused.json');
const NUMBER = '8000000001';
const reply = (obj: Record<string, unknown>, flag = true) => JSON.stringify({ flag, msg: '', obj: { flag: 'S', b2cflag: '0', ...obj } });
const row = (message: string, datetime: string, extra: Record<string, unknown> = {}) => ({ message, datetime, ...extra });

describe('RRS Logistics replies', () => {
  it('reads the order\'s rows newest first, once each, without the name', () => {
    const result = parseRrsReply(found, ` ${NUMBER} `);
    expect(result.events!.map(({ local_time, description }) => [local_time, description])).toEqual([
      ['2026-03-04T15:22:00', '您的订单已签收'],
      ['2026-03-04T08:05:30', '您的订单正在派送中'],
      ['2026-03-03T18:40:12', '您的订单已到达【上海闵行网点】'],
      ['2026-03-02T09:15:00', '您的订单已从【青岛黄岛仓】出库'],
    ]);
    expect(result.events![0]).toMatchObject({ stage: 'delivered' });
    expect(result).toMatchObject({ status: 'delivered', current_stage: 'delivered', last_status_text: '已签收', last_update: null,
      last_update_local: '2026-03-04T15:22:00', expected_delivery: null });
    expect(result).not.toHaveProperty('canonical_tracking_number');
    expect(JSON.stringify(result)).not.toMatch(/EXAMPLE/);
  });

  it('keeps the courier\'s name and mobile and a branch\'s phone', () => {
    const rows = [row('【示例市】日日顺小哥：【示例甲】【13800000000】正在为您派件，感谢您的耐心等待', '2026-03-04 08:05:30'),
      row('货物已到达网点,服务电话:13800000000', '2026-03-03 18:40:12')];
    const result = parseRrsReply(reply({ gdstatus: '派送中', ddlist: rows }), NUMBER);
    expect(result.events!.map(({ description, stage }) => [description, stage])).toEqual([
      ['【示例市】日日顺小哥：【示例甲】【13800000000】正在为您派件', 'out_for_delivery'],
      ['货物已到达网点,服务电话:13800000000', 'in_transit']]);
    expect(result).toMatchObject({ courier_name: '示例甲', courier_phone: '13800000000' });
    expect(viewerText(result)).not.toMatch(/示例甲/);
    const signed = parseRrsReply(reply({ gdstatus: '已签收', ddlist: [row('您的订单已签收，签收人：示例乙', '2026-03-04 15:22:00')] }), NUMBER);
    expect(signed.signed_by).toBe('示例乙');
    expect(viewerText(signed)).not.toContain('示例乙');
  });

  it('reads a B2C order\'s headings, the map of several orders and a time without seconds', () => {
    const rows = [row('', '2026/3/5 9:05', { oneNodemes: '已签收' }), row('订单已出库', '2026-03-04 10:00:00', { oneNodemes: '已出库' })];
    expect(parseRrsReply(reply({ b2cflag: '1', gdstatus: '已签收', ddlist: rows }), NUMBER).events!.map((event) => [event.local_time, event.description]))
      .toEqual([['2026-03-05T09:05:00', '已签收'], ['2026-03-04T10:00:00', '订单已出库']]);
    const map = { b2cflag: '1', ddMap: { '8000000002': [row('订单已出库', '2026-03-04 10:00:00')], [NUMBER]: [row('订单已签收', '2026-03-05 10:00:00')] },
      gdstatusList: ['已出库', '已签收'] };
    expect(parseRrsReply(reply(map), NUMBER)).toMatchObject({ last_status_text: '已签收', status: 'delivered' });
    expect(parseRrsReply(reply({ b2cflag: '1', ddMap: { '8000000002': [row('订单已签收', '2026-03-05 10:00:00')] } }), NUMBER))
      .toMatchObject({ canonical_tracking_number: '8000000002', last_status_text: '订单已签收' });
    expect(() => parseRrsReply(reply({ b2cflag: '1', ddMap: { '8000000002': [], '8000000003': [] } }), NUMBER)).toThrow(expect.objectContaining({ kind: 'schema' }));
  });

  it('reads the not-found answers, orders without rows, a refused code and other replies', () => {
    for (const body of [missing, unknown, reply({ gdstatus: '' })]) {
      expect(() => parseRrsReply(body, NUMBER), body).toThrow(expect.objectContaining({ kind: 'not_found' }));
    }
    for (const body of [reply({ gdstatus: '已下单' }), reply({ gdstatus: '已下单', ddlist: [] })]) {
      expect(() => parseRrsReply(body, NUMBER), body).toThrow(expect.objectContaining({ name: 'NoHistoryError' }));
    }
    expect(() => parseRrsReply(refused, NUMBER)).toThrow(expect.objectContaining({ kind: 'challenge' }));
    expect(() => parseRrsReply(JSON.stringify({ flag: false, msg: '系统繁忙', obj: null }), NUMBER)).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    for (const body of ['<html></html>', '{}', reply({ b2cflag: '2', ddlist: [] }), reply({ ddlist: {} }),
      reply({ ddlist: [row('订单已签收', '2026-02-30 10:00:00')] }), reply({ ddlist: [row('订单已签收', '05.03.2026 10:00')] }), reply({ ddlist: ['x'] })]) {
      expect(() => parseRrsReply(body, NUMBER), body).toThrow(expect.objectContaining({ kind: 'schema' }));
    }
  });

  it('takes 6 to 32 letters, digits and dashes with a digit', () => {
    expect(normalizeRrsNumber(` ${NUMBER} `)).toBe(NUMBER);
    for (const other of ['80001', 'RRSWLCN', '8000 000001', `${NUMBER},8000000002`, '1'.repeat(33)]) {
      expect(() => normalizeRrsNumber(other), other).toThrow(expect.objectContaining({ kind: 'invalid_input' }));
    }
  });
});

describe('RRS Logistics tracker', () => {
  const picture = () => new Response(new Uint8Array([0xff, 0xd8, 0xff]), { headers: new Headers([['Content-Type', 'image/jpeg;charset=UTF-8'],
    ['Set-Cookie', 'acw_tc=edge; path=/; HttpOnly'], ['Set-Cookie', 'rrswlgw_sessionKey=session!1; Path=/']]) });
  const site = (answers: (() => Response)[], codes: string[]) => vi.fn<typeof fetch>(async (url, init) => {
    const headers = new Headers(init?.headers);
    expect(headers.get('referer')).toBe(RRS_PAGE);
    if (String(url) === RRS_CAPTCHA) return picture();
    expect([String(url), init?.method, headers.get('cookie')]).toEqual([RRS_LOOKUP, 'POST', 'acw_tc=edge; rrswlgw_sessionKey=session!1']);
    expect(codes).toContain(new URLSearchParams(String(init?.body)).get('verificationcode'));
    expect(init?.body).toBe(rrsRequest(NUMBER, new URLSearchParams(String(init?.body)).get('verificationcode')!));
    return answers.shift()!();
  });
  const tracker = (fetcher: typeof fetch, readings: string[]) => {
    const solveCaptcha = vi.fn(async () => readings.shift() ?? '0000');
    return { solveCaptcha, tracker: new RrsLogisticsTracker({ fetcher, recorder: NOOP_RECORDER, solveCaptcha }) };
  };

  it('reads a picture, posts the number with it in the picture\'s session and tries a new picture after a refusal', async () => {
    const run = tracker(site([() => new Response(refused), () => new Response(found)], ['1111', '2222']), ['1111', 'ab12', '2222']);
    await expect(run.tracker.fetch(NUMBER)).resolves.toMatchObject({ status: 'delivered' });
    expect(run.solveCaptcha).toHaveBeenCalledTimes(3);
    await expect(tracker(site([() => new Response(missing)], ['1111']), ['1111']).tracker.fetch(NUMBER)).rejects.toMatchObject({ kind: 'not_found' });
    const spent = site(Array.from({ length: 4 }, () => () => new Response(refused)), ['0000']);
    await expect(tracker(spent, []).tracker.fetch(NUMBER)).rejects.toMatchObject({ kind: 'challenge' });
    expect(spent).toHaveBeenCalledTimes(8);
  });

  it('reads blocked, limited and moved answers', async () => {
    const html = vi.fn<typeof fetch>(async () => new Response('<html></html>', { headers: { 'Content-Type': 'text/html' } }));
    await expect(tracker(html, ['1111']).tracker.fetch(NUMBER)).rejects.toMatchObject({ kind: 'schema' });
    for (const [status, kind] of [[403, 'challenge'], [429, 'rate_limited'], [404, 'transport']] as const) {
      const answer = vi.fn<typeof fetch>(async () => new Response('', { status }));
      await expect(tracker(answer, ['1111']).tracker.fetch(NUMBER)).rejects.toMatchObject({ kind });
    }
  });
});
