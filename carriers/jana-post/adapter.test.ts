import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { JANA_POST_LOOKUP, janaPostPage, janaPostRequest, JanaPostTracker, normalizeJanaPostNumber, parseJanaPostReply } from './adapter.js';

const fixture = (name: string) => readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8');
const found = fixture('found.json');
const missing = fixture('not-found.json');
const CODE = 'YT0000000000001';
const reply = (orderStatus: unknown, rows: unknown[] = [], resultCode = 0) =>
  JSON.stringify({ result_code: resultCode, result_msg: 'OK', data: { recordcount: rows.length, customInfo: { transporttime: '', orderStatus }, rows } });

describe('Jańa Post replies', () => {
  it('reads a tracked order\'s rows newest first, once each, without people', () => {
    const result = parseJanaPostReply(found, CODE.toLowerCase());
    expect(result.events!.map(({ local_time, description, stage }) => [local_time, description, stage])).toEqual([
      ['2026-03-12T16:40:00', 'Delivered to the recipient', 'delivered'],
      ['2026-03-11T10:05:00', 'Arrived at the pick-up point', expect.any(String)],
      ['2026-03-08T09:00:00', 'Customs clearance', expect.any(String)],
      ['2026-03-04T22:15:00', 'Departed from the warehouse in China', 'in_transit'],
      ['2026-03-03T14:30:00', 'Arrived at the warehouse in China', expect.any(String)],
    ]);
    expect(result).toMatchObject({ status: 'delivered', current_stage: 'delivered', last_status_text: 'Delivered to the recipient',
      last_update: null, last_update_local: '2026-03-12T16:40:00', expected_delivery: null });
    expect(JSON.stringify(result)).not.toMatch(/EXAMPLE|\+7 700/);
    // A time can state its offset or come day first.
    expect(parseJanaPostReply(reply('TRACKED', [{ message: 'Delivered', operationtime: '2026-03-12T16:40:00+05:00' }]), CODE).events)
      .toEqual([{ time: '2026-03-12T16:40:00+05:00', description: 'Delivered', stage: 'delivered', stage_source: expect.any(String) }]);
    expect(parseJanaPostReply(reply(null, [{ message: 'Delivered', operationtime: '12.03.2026 16:40' }]), CODE).events)
      .toEqual([{ local_time: '2026-03-12T16:40:00', description: 'Delivered', stage: 'delivered', stage_source: expect.any(String) }]);
  });

  it('reads the not-found answer, orders on their way to the warehouse and other replies', () => {
    expect(() => parseJanaPostReply(missing, CODE)).toThrow(expect.objectContaining({ kind: 'not_found' }));
    for (const status of ['IN_PROCESS', 'PDD_NOT_ARRIVED', 'TRACKED']) {
      expect(() => parseJanaPostReply(reply(status), CODE), status).toThrow(expect.objectContaining({ name: 'NoHistoryError' }));
    }
    expect(() => parseJanaPostReply(reply(null, [], -1), CODE)).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    for (const body of ['<html></html>', '{}', reply(null), reply('LOST'), reply('TRACKED', [{ message: 'Delivered', operationtime: '2026-02-30 10:00:00' }]),
      reply('TRACKED', [{ message: 'Delivered', operationtime: '12 Mar 2026' }])]) {
      expect(() => parseJanaPostReply(body, CODE), body).toThrow(expect.objectContaining({ kind: 'schema' }));
    }
  });

  it('takes 6 to 40 letters, digits and dashes with a digit, upper-cased', () => {
    expect(normalizeJanaPostNumber(` ${CODE.toLowerCase()} `)).toBe(CODE);
    for (const other of ['YT123', 'JANAPOST', 'YT 0000000001', `${CODE}/..`, '1'.repeat(41)]) {
      expect(() => normalizeJanaPostNumber(other), other).toThrow(expect.objectContaining({ kind: 'invalid_input' }));
    }
  });
});

describe('Jańa Post tracker', () => {
  const tracker = (fetcher: typeof fetch) => new JanaPostTracker({ fetcher, recorder: NOOP_RECORDER });
  const site = (response: () => Response) => vi.fn<typeof fetch>(async (url, init) => {
    const headers = new Headers(init?.headers);
    expect([String(url), init?.method, init?.body, headers.get('referer'), headers.get('content-type')])
      .toEqual([JANA_POST_LOOKUP, 'POST', janaPostRequest(CODE), janaPostPage(CODE), 'application/json']);
    return response();
  });

  it('posts the code as the page does', async () => {
    await expect(tracker(site(() => new Response(found))).fetch(CODE)).resolves.toMatchObject({ status: 'delivered' });
    await expect(tracker(site(() => new Response(missing))).fetch(CODE)).rejects.toMatchObject({ kind: 'not_found' });
    for (const [response, kind] of [[new Response('', { status: 404 }), 'transport'], [new Response('', { status: 429 }), 'rate_limited'],
      [new Response('', { status: 403 }), 'challenge']] as const) {
      await expect(tracker(site(() => response)).fetch(CODE)).rejects.toMatchObject({ kind });
    }
  });
});
