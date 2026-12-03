import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { ChinaRailwayExpressTracker, CRE_CAPTCHA, CRE_LOOKUP, CRE_PAGE, creRequest, normalizeCreNumber, parseCreReply } from './adapter.js';

const fixture = (name: string) => readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8');
const found = fixture('found.json');
const missing = fixture('not-found.json');
const refused = fixture('refused.json');
const NUMBER = 'K1000000001';
const row = (operateTime: string, outTrackingRecord: string, extra: Record<string, unknown> = {}) =>
  ({ ticketAllNo: NUMBER, operateName: '', operateTime, outTrackingRecord, trackingRecord: '', ...extra });
const reply = (...items: unknown[]) => JSON.stringify({ msg: '查询成功', status: 0, data: items });
const item = (result: unknown, code = 200) => ({ code, message: '', result });

describe('China Railway Express replies', () => {
  it('reads the waybill\'s rows newest first, once each, preferring the customers\' record', () => {
    const result = parseCreReply(found, ` ${NUMBER.toLowerCase()} `);
    expect(result.events!.map(({ local_time, description }) => [local_time, description])).toEqual([
      ['2026-03-03T15:22:00', '【上海】快件已签收'],
      ['2026-03-03T08:05:30', '【上海】快件正在派送中'],
      ['2026-03-02T21:40:00', '快件已装车发往【上海】'],
      ['2026-03-02T09:15:00', '【北京】快件已揽收'],
    ]);
    expect(result.events![0]).toMatchObject({ stage: 'delivered' });
    expect(result).toMatchObject({ status: 'delivered', last_status_text: '签收', last_update: null,
      last_update_local: '2026-03-03T15:22:00', expected_delivery: null });
    expect(result).not.toHaveProperty('canonical_tracking_number');
    expect(JSON.stringify(result)).not.toMatch(/EXAMPLE/);
  });

  it('picks the waybill among several items, and stands the operation in for missing records', () => {
    const other = item([row('2026-03-03 10:00', '快件已揽收', { ticketAllNo: 'K1000000002' })]);
    const own = item([row('2026-03-03 11:00', '', { operateName: '签收' })]);
    expect(parseCreReply(reply(other, own), NUMBER).events).toEqual([{ local_time: '2026-03-03T11:00:00', description: '签收',
      stage: 'delivered', stage_source: expect.any(String) }]);
    expect(parseCreReply(reply(item(null, 4001), own), NUMBER).last_status_text).toBe('签收');
    expect(() => parseCreReply(reply(other, item([row('2026-03-03 11:00', '快件已揽收', { ticketAllNo: 'K1000000003' })])), NUMBER))
      .toThrow(expect.objectContaining({ kind: 'schema' }));
  });

  it('reads the not-found answers, a refused code and other replies as the page does', () => {
    for (const body of [missing, reply(), reply(item([])), reply(item([row('2026-03-03 10:00', 'x')], 500))]) {
      expect(() => parseCreReply(body, NUMBER), body).toThrow(expect.objectContaining({ kind: 'not_found' }));
    }
    expect(() => parseCreReply(refused, NUMBER)).toThrow(expect.objectContaining({ kind: 'challenge' }));
    expect(() => parseCreReply(JSON.stringify({ msg: '系统繁忙', status: -1 }), NUMBER)).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    for (const body of ['<html></html>', '{}', JSON.stringify({ status: 0, data: {} }), reply('x'), reply(item(['x'])),
      reply(item([row('2026-02-30 10:00:00', '快件已签收')])), reply(item([row('03/03/2026 10:00', '快件已签收')])),
      reply(item([row('2026-03-03 10:00:00', '', { trackingRecord: '' })]))]) {
      expect(() => parseCreReply(body, NUMBER), body).toThrow(expect.objectContaining({ kind: 'schema' }));
    }
  });

  it('takes 6 to 18 letters and digits with a digit, upper-cased', () => {
    expect(normalizeCreNumber(` ${NUMBER.toLowerCase()} `)).toBe(NUMBER);
    for (const other of ['K1234', 'ZTKYCRE', 'K100 0000001', 'K-1000000001', '1'.repeat(19)]) {
      expect(() => normalizeCreNumber(other), other).toThrow(expect.objectContaining({ kind: 'invalid_input' }));
    }
  });
});

describe('China Railway Express tracker', () => {
  const picture = () => new Response(new Uint8Array([0xff, 0xd8, 0xff]), {
    headers: new Headers([['Content-Type', 'image/jpeg'], ['Set-Cookie', 'JSESSIONID=session1; Path=/webchat; HttpOnly']]) });
  const site = (answers: (() => Response)[]) => vi.fn<typeof fetch>(async (url, init) => {
    const headers = new Headers(init?.headers);
    expect(headers.get('referer')).toBe(CRE_PAGE);
    if (String(url) === CRE_CAPTCHA) return picture();
    const code = (JSON.parse(new URLSearchParams(String(init?.body)).get('data')!) as { tpyzm: string }).tpyzm;
    expect([String(url), init?.method, headers.get('cookie'), init?.body]).toEqual([CRE_LOOKUP, 'POST', 'JSESSIONID=session1', creRequest(NUMBER, code)]);
    return answers.shift()!();
  });
  const tracker = (fetcher: typeof fetch, readings: string[]) => {
    const solveCaptcha = vi.fn(async () => readings.shift() ?? 'AAAA');
    return { solveCaptcha, tracker: new ChinaRailwayExpressTracker({ fetcher, recorder: NOOP_RECORDER, solveCaptcha }) };
  };

  it('reads a picture, posts the waybill with it in the picture\'s session and tries a new picture after a refusal', async () => {
    const run = tracker(site([() => new Response(refused), () => new Response(found)]), ['B6VK', 'B6-K', 'nMrm']);
    await expect(run.tracker.fetch(NUMBER)).resolves.toMatchObject({ status: 'delivered' });
    expect(run.solveCaptcha).toHaveBeenCalledTimes(3);
    await expect(tracker(site([() => new Response(missing)]), ['B6VK']).tracker.fetch(NUMBER)).rejects.toMatchObject({ kind: 'not_found' });
    const spent = site(Array.from({ length: 4 }, () => () => new Response(refused)));
    await expect(tracker(spent, []).tracker.fetch(NUMBER)).rejects.toMatchObject({ kind: 'challenge' });
    expect(spent).toHaveBeenCalledTimes(8);
  });

  it('reads blocked, limited and moved answers', async () => {
    const html = vi.fn<typeof fetch>(async () => new Response('<html></html>', { headers: { 'Content-Type': 'text/html' } }));
    await expect(tracker(html, ['B6VK']).tracker.fetch(NUMBER)).rejects.toMatchObject({ kind: 'schema' });
    for (const [status, kind] of [[403, 'challenge'], [429, 'rate_limited'], [404, 'transport']] as const) {
      const answer = vi.fn<typeof fetch>(async () => new Response('', { status }));
      await expect(tracker(answer, ['B6VK']).tracker.fetch(NUMBER)).rejects.toMatchObject({ kind });
    }
  });
});
