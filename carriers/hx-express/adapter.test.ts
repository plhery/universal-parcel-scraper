import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { carrierIdFromName } from '../../core/catalog/hints.js';
import { detectCarrierMatch } from '../../core/detection/index.js';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { adapter, HX_LOOKUP, HX_PAGE, hxForm, HxTracker, normalizeHxNumber, parseHxReply } from './adapter.js';

const fixture = (name: string) => readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8');
const found = fixture('found.json');
const missing = fixture('not-found.json');
const NUMBER = 'HX1000000001';
const json = (body: string, status = 200, headers: Record<string, string> = {}) => () =>
  new Response(body, { status, headers: { 'Content-Type': 'application/json; charset=UTF-8', ...headers } });
const environment = (fetcher: typeof fetch) => ({ fetcher, recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });
const answer = (data: unknown, status: unknown = '1') => JSON.stringify({ status, data });
const parcel = (...list: unknown[]) => ({ number: NUMBER, list });
const row = (statusRemark: string, statusTime: unknown) => ({ statusRemark, statusTime });

describe('HX Express replies', () => {
  it('reads the rows newest first on their wall clocks and stages them by their wording', () => {
    const result = parseHxReply(found, NUMBER.toLowerCase());
    expect(result.events!.map(({ local_time, description, stage }) => [local_time, description, stage ?? null])).toEqual([
      ['2026-03-07T11:05:00', '已签收', 'delivered'],
      ['2026-03-06T14:30:00', '派送中', 'out_for_delivery'],
      ['2026-03-05T09:15:00', '清关中', 'customs'],
      ['2026-03-03T18:40:00', '已出库', 'in_transit'],
      ['2026-03-02T10:12:00', '已入库', 'accepted'],
    ]);
    expect(result.events!.every((event) => event.time === undefined)).toBe(true);
    expect(result).toMatchObject({ status: 'delivered', current_stage: 'delivered', last_status_text: '已签收', last_update: null,
      last_update_local: '2026-03-07T11:05:00', expected_delivery: null });
  });

  it('keeps a stated offset, and reads an object of entries as the page does', () => {
    const result = parseHxReply(answer({ [NUMBER]: parcel(row('Arrived at destination country', '2026-03-05T08:00:00+08:00'),
      row('已出库', '2026/3/4 22:10')) }, 1), NUMBER);
    expect(result.events!.map(({ time, local_time }) => time ?? local_time)).toEqual(['2026-03-05T08:00:00+08:00', '2026-03-04T22:10:00']);
    expect(result).toMatchObject({ status: 'in_transit', last_update: '2026-03-05T08:00:00+08:00' });
    expect(parseHxReply(answer([{ list: [row('已入仓', '2026-03-04 22:10:00')] }]), NUMBER)).toMatchObject({ status: 'unknown', last_status_text: '已入仓' });
  });

  it('reads the service’s message for an unknown number as not found, other answers as inconclusive', () => {
    expect(() => parseHxReply(missing, NUMBER)).toThrow(expect.objectContaining({ kind: 'not_found' }));
    for (const body of [JSON.stringify({ status: '-1', output: '查询失败，请稍后再试！' }), JSON.stringify({ status: 0 }),
      answer([]), answer([{ ...parcel(), number: 'HX1000000002' }])]) {
      expect(() => parseHxReply(body, NUMBER), body).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    }
  });

  it('reads an entry without rows as without history, and other replies as schema errors', () => {
    expect(() => parseHxReply(answer([parcel()]), NUMBER)).toThrow(expect.objectContaining({ name: 'NoHistoryError' }));
    for (const body of ['0', '<html></html>', '{}', answer('x'), answer(['x']), answer([{ number: NUMBER, list: 'x' }]),
      answer([parcel(row('已签收', 'soon'))]), answer([parcel(row('已签收', '2026-02-30 10:00:00'))])]) {
      expect(() => parseHxReply(body, NUMBER), body).toThrow(expect.objectContaining({ kind: 'schema' }));
    }
  });

  it('takes 5 to 40 letters, digits and hyphens with a digit', () => {
    expect(normalizeHxNumber(` ${NUMBER.toLowerCase()} `)).toBe(NUMBER);
    for (const other of ['HX12', 'HXEXPRESS', `${NUMBER},${NUMBER}`, '1'.repeat(41)]) {
      expect(() => normalizeHxNumber(other), other).toThrow(expect.objectContaining({ kind: 'invalid_input' }));
    }
  });

  it('takes the firm’s names and claims no shape', () => {
    for (const name of ['HX Express', '汇翔国际快递', '广州汇翔国际货运代理有限公司']) expect(carrierIdFromName(name), name).toBe('hx-express');
    expect(detectCarrierMatch(NUMBER).candidates ?? []).not.toContain('hx-express');
  });
});

describe('HX Express tracker', () => {
  const tracker = (reply: () => Response) => {
    const fetcher = vi.fn<typeof fetch>(async (url, init) => {
      const headers = new Headers(init?.headers);
      expect([String(url), init?.method, init?.body, headers.get('referer'), headers.get('x-requested-with')])
        .toEqual([HX_LOOKUP, 'POST', `action=massActivity&user_action=tracking&billcodelist=${NUMBER}`, HX_PAGE, 'XMLHttpRequest']);
      return reply();
    });
    return { fetcher, tracker: new HxTracker({ fetcher, recorder: NOOP_RECORDER }) };
  };

  it('posts the form as the page does and reads the answers', async () => {
    expect(hxForm(NUMBER)).toBe(`action=massActivity&user_action=tracking&billcodelist=${NUMBER}`);
    await expect(tracker(json(found)).tracker.fetch(NUMBER)).resolves.toMatchObject({ status: 'delivered' });
    await expect(tracker(json(missing)).tracker.fetch(NUMBER)).rejects.toMatchObject({ kind: 'not_found' });
    const { fetcher } = tracker(json(missing));
    await expect(adapter(environment(fetcher)).recognize!(NUMBER)).resolves.toEqual({ known: false });
  });

  it('reads blocked, limited and moved answers', async () => {
    await expect(tracker(json('<html><script>var arg1="acw_sc__v2";</script></html>', 200, { 'Content-Type': 'text/html' })).tracker.fetch(NUMBER))
      .rejects.toMatchObject({ kind: 'challenge' });
    await expect(tracker(json('{}', 429)).tracker.fetch(NUMBER)).rejects.toMatchObject({ kind: 'rate_limited' });
    await expect(tracker(json('0', 400)).tracker.fetch(NUMBER)).rejects.toMatchObject({ kind: 'transport' });
    await expect(tracker(() => new Response(null, { status: 301, headers: { Location: 'https://www.hx-ep.com/' } })).tracker.fetch(NUMBER))
      .rejects.toMatchObject({ kind: 'transport' });
  });
});
