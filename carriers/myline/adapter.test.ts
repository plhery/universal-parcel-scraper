import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { carrierIdFromName } from '../../core/catalog/hints.js';
import { detectCarrierMatch } from '../../core/detection/index.js';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { adapter, MYLINE_LOOKUP, MYLINE_PAGE, mylineForm, MylineTracker, normalizeMylineNumber, parseMylineReply } from './adapter.js';

const fixture = (name: string) => readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8');
const found = fixture('found.json');
const NUMBER = 'ML1000000001';
// The invented number of the live answer.
const UNKNOWN = 'ML1234567890';
const unknown = fixture('unknown.json');
const json = (body: string, status = 200) => () => new Response(body, { status, headers: { 'Content-Type': 'application/json;charset=UTF-8' } });
const environment = (fetcher: typeof fetch) => ({ fetcher, recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });
const answer = (...entries: unknown[]) => JSON.stringify({ body: JSON.stringify(entries), message: '请求成功', result_code: 0 });
const row = (scanTime: string, remark: string, scanStation = '') => ({ scanTime, scanStation, remark });

describe('Myline replies', () => {
  it('reads the entry’s rows newest first on their wall clocks', () => {
    const result = parseMylineReply(found, NUMBER.toLowerCase());
    expect(result.events!.map(({ local_time, description, location }) => [local_time, description, location ?? null])).toEqual([
      ['2026-03-11T14:20:00', 'Delivered', 'Los Angeles'],
      ['2026-03-10T07:45:00', 'Out for delivery', 'Los Angeles'],
      ['2026-03-04T22:10:00', '航班已起飞', '杭州'],
      ['2026-03-02T09:30:00', '快件已到达义乌仓库', '义乌'],
    ]);
    expect(result).toMatchObject({ status: 'delivered', current_stage: 'delivered', last_status_text: 'Delivered', last_update: null,
      last_update_local: '2026-03-11T14:20:00' });
  });

  it('finds the entry by either of its numbers, and takes the list itself as the body', () => {
    const entry = { jobno: 'ML1000000002', refno: NUMBER, podInfoDTOList: [row('2026-03-02 09:30:00', 'Out for delivery')] };
    expect(parseMylineReply(answer({ jobno: 'ML1000000003' }, entry), NUMBER)).toMatchObject({ status: 'out_for_delivery' });
    expect(parseMylineReply(JSON.stringify({ body: [entry], result_code: 0 }), NUMBER)).toMatchObject({ status: 'out_for_delivery' });
  });

  it('reads the bare echo an unknown number gets as inconclusive, which recognition takes as absent', () => {
    expect(() => parseMylineReply(unknown, UNKNOWN)).toThrow(expect.objectContaining({ kind: 'indeterminate', reason: 'portal_not_found' }));
    expect(() => parseMylineReply(answer({ jobno: UNKNOWN, podInfoDTOList: [] }), UNKNOWN))
      .toThrow(expect.objectContaining({ kind: 'indeterminate', reason: 'portal_not_found' }));
  });

  it('reads an entry with a number of its own or rows, but no usable row, as without history', () => {
    for (const entry of [{ jobno: NUMBER, refno: 'DLV000000001' }, { jobno: NUMBER, podInfoDTOList: [row('2026-03-01 18:00:00', '')] }]) {
      expect(() => parseMylineReply(answer(entry), NUMBER)).toThrow(expect.objectContaining({ name: 'NoHistoryError', reason: 'listed' }));
    }
  });

  it('reads failures, empty lists and other numbers as inconclusive', () => {
    for (const body of [JSON.stringify({ body: '', message: '系统繁忙', result_code: 1 }), JSON.stringify({ body: '', result_code: 0 }), answer(),
      answer({ jobno: 'ML1000000002', podInfoDTOList: [row('2026-03-02 09:30:00', 'Delivered')] }),
      answer({ jobno: NUMBER }, { refno: NUMBER })]) {
      expect(() => parseMylineReply(body, NUMBER), body).toThrow(expect.objectContaining({ kind: 'indeterminate', name: 'IndeterminateError' }));
    }
  });

  it('reads other replies as schema errors', () => {
    for (const body of ['<html></html>', '{}', JSON.stringify({ body: '[', result_code: 0 }), JSON.stringify({ body: {}, result_code: 0 }), answer('x'),
      answer({ jobno: NUMBER, podInfoDTOList: {} }), answer({ jobno: NUMBER, podInfoDTOList: [row('soon', 'Delivered')] }),
      answer({ jobno: NUMBER, podInfoDTOList: [row('2026-02-30 10:00:00', 'Delivered')] })]) {
      expect(() => parseMylineReply(body, NUMBER), body).toThrow(expect.objectContaining({ kind: 'schema' }));
    }
  });

  it('takes 5 to 40 letters, digits and hyphens with a digit', () => {
    expect(normalizeMylineNumber(` ${NUMBER.toLowerCase()} `)).toBe(NUMBER);
    for (const other of ['ML12', 'MYLINE', `${NUMBER},${NUMBER}`, '1'.repeat(41)]) {
      expect(() => normalizeMylineNumber(other), other).toThrow(expect.objectContaining({ kind: 'invalid_input' }));
    }
  });

  it('takes the firm’s names and claims no shape', () => {
    for (const name of ['Myline', 'Myline56']) expect(carrierIdFromName(name), name).toBe('myline');
    expect(detectCarrierMatch(NUMBER).candidates ?? []).not.toContain('myline');
  });
});

describe('Myline tracker', () => {
  const tracker = (reply: () => Response, number = NUMBER) => {
    const fetcher = vi.fn<typeof fetch>(async (url, init) => {
      const headers = new Headers(init?.headers);
      expect([String(url), init?.method, init?.body, headers.get('content-type'), headers.get('referer')])
        .toEqual([MYLINE_LOOKUP, 'POST', mylineForm(number), 'application/x-www-form-urlencoded;charset=UTF-8', MYLINE_PAGE]);
      return reply();
    });
    return { fetcher, tracker: new MylineTracker({ fetcher, recorder: NOOP_RECORDER }) };
  };

  it('posts the form the page posts and reads the answers', async () => {
    expect(new URLSearchParams(mylineForm(NUMBER)).get('body')).toBe(`{"noList":"${NUMBER}"}`);
    expect(new URLSearchParams(mylineForm(NUMBER)).get('head')).toBe('{}');
    await expect(tracker(json(found)).tracker.fetch(NUMBER)).resolves.toMatchObject({ status: 'delivered' });
    await expect(tracker(json(unknown), UNKNOWN).tracker.fetch(UNKNOWN)).rejects.toMatchObject({ kind: 'indeterminate', reason: 'portal_not_found' });
    const { fetcher } = tracker(json(unknown), UNKNOWN);
    await expect(adapter(environment(fetcher)).recognize!(UNKNOWN)).resolves.toEqual({ known: false });
  });

  it('reads blocked, limited and moved answers', async () => {
    await expect(tracker(json('<html><title>Just a moment...</title></html>', 403)).tracker.fetch(NUMBER)).rejects.toMatchObject({ kind: 'challenge' });
    await expect(tracker(json('{}', 429)).tracker.fetch(NUMBER)).rejects.toMatchObject({ kind: 'rate_limited' });
    await expect(tracker(json('<html></html>', 404)).tracker.fetch(NUMBER)).rejects.toMatchObject({ kind: 'transport' });
  });
});
