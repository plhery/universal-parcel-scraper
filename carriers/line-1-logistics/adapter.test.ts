import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { carrierIdFromName } from '../../core/catalog/hints.js';
import { detectCarrierMatch } from '../../core/detection/index.js';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { adapter, LINE_ONE_PAGE, lineOneLookup, LineOneTracker, normalizeLineOneNumber, parseLineOneReply } from './adapter.js';

const fixture = (name: string) => readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8');
const found = fixture('found.json');
const missing = fixture('not-found.json');
const NUMBER = 'L1T1000000001';
const json = (body: string, status = 200) => () => new Response(body, { status, headers: { 'Content-Type': 'application/json' } });
const environment = (fetcher: typeof fetch) => ({ fetcher, recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });
const answer = (fields: Record<string, unknown>) => JSON.stringify({ parcelNo: NUMBER, ...fields });

describe('Line-1 Logistics replies', () => {
  it('reads the traces newest first on their wall clocks, delivered when the status says so', () => {
    const result = parseLineOneReply(found, NUMBER.toLowerCase());
    expect(result.events!.map(({ local_time, description }) => [local_time, description])).toEqual([
      ['2026-03-09T14:20:00', 'Delivered'],
      ['2026-03-06T07:45:00', 'Arrived at Perth airport'],
      ['2026-03-04T22:10:00', 'Departed from origin airport'],
      ['2026-03-02T09:30:00', 'Shipment information received'],
    ]);
    expect(result).toMatchObject({ status: 'delivered', current_stage: 'delivered', last_status_text: 'Delivered', last_update: null,
      last_update_local: '2026-03-09T14:20:00' });
    expect(JSON.stringify(result)).not.toMatch(/Perth"|Express|AU1000000001/);
  });

  it('takes the second number the reply names, stages by the traces when the status says nothing, and keeps stated offsets', () => {
    const traces = [{ time: '2026-03-04T22:10:00+08:00', description: 'Departed from origin airport' },
      { time: '2026-03-05T08:00:00+08:00', description: 'Out for delivery' }];
    expect(parseLineOneReply(answer({ trackingNo: 'AU1000000001', status: '', traces }), 'AU1000000001')).toMatchObject({
      status: 'out_for_delivery', current_stage: 'out_for_delivery', last_status_text: 'Out for delivery', last_update: '2026-03-05T08:00:00+08:00',
      events: [{ time: '2026-03-05T08:00:00+08:00', description: 'Out for delivery' }, { time: '2026-03-04T22:10:00+08:00' }],
    });
  });

  it('reads the 404 answer as not found, a short number as refused, and other answers or numbers as inconclusive', () => {
    expect(() => parseLineOneReply(missing, NUMBER, 404)).toThrow(expect.objectContaining({ kind: 'not_found' }));
    expect(() => parseLineOneReply(JSON.stringify({ error: '请输入完整单号' }), NUMBER, 400)).toThrow(expect.objectContaining({ kind: 'invalid_input' }));
    expect(() => parseLineOneReply(JSON.stringify({ error: '服务器错误' }), NUMBER, 404)).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    expect(() => parseLineOneReply('<html>Not Found</html>', NUMBER, 404)).toThrow(expect.objectContaining({ kind: 'transport' }));
    for (const body of [JSON.stringify({ error: 'busy' }), answer({ parcelNo: 'L1T1000000002', traces: [] })]) {
      expect(() => parseLineOneReply(body, NUMBER), body).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    }
  });

  it('reads a status without traces as a summary, a bare record as without history, and other replies as schema errors', () => {
    expect(parseLineOneReply(answer({ status: 'Delivered', traces: [] }), NUMBER)).toMatchObject({ status: 'delivered', summary_only: true,
      last_status_text: 'Delivered', events: [] });
    expect(() => parseLineOneReply(answer({ traces: [] }), NUMBER)).toThrow(expect.objectContaining({ name: 'NoHistoryError' }));
    for (const body of ['<html></html>', '{}', '[]', answer({ traces: {} }), answer({ traces: ['x'] }),
      answer({ traces: [{ time: 'soon', description: 'Delivered' }] }), answer({ traces: [{ time: '2026-02-30 10:00', description: 'Delivered' }] })]) {
      expect(() => parseLineOneReply(body, NUMBER), body).toThrow(expect.objectContaining({ kind: 'schema' }));
    }
  });

  it('takes 5 to 40 letters, digits and hyphens with a digit', () => {
    expect(normalizeLineOneNumber(` ${NUMBER.toLowerCase()} `)).toBe(NUMBER);
    expect(normalizeLineOneNumber('618-12345675')).toBe('618-12345675');
    for (const other of ['L1T1', 'LINEONE', `${NUMBER},${NUMBER}`, '1'.repeat(41)]) {
      expect(() => normalizeLineOneNumber(other), other).toThrow(expect.objectContaining({ kind: 'invalid_input' }));
    }
  });

  it('takes the firm’s names and claims no shape', () => {
    for (const name of ['Line-1 Logistics', 'Line-1 Logistics Pty Ltd']) expect(carrierIdFromName(name), name).toBe('line-1-logistics');
    expect(detectCarrierMatch(NUMBER).candidates ?? []).not.toContain('line-1-logistics');
  });
});

describe('Line-1 Logistics tracker', () => {
  const tracker = (reply: () => Response) => {
    const fetcher = vi.fn<typeof fetch>(async (url, init) => {
      expect([String(url), new Headers(init?.headers).get('referer')]).toEqual([lineOneLookup(NUMBER), LINE_ONE_PAGE]);
      return reply();
    });
    return { fetcher, tracker: new LineOneTracker({ fetcher, recorder: NOOP_RECORDER }) };
  };

  it('asks the service the page asks and reads its answers', async () => {
    expect(lineOneLookup(NUMBER)).toBe(`https://air.line-1.com/api/track?no=${NUMBER}`);
    await expect(tracker(json(found)).tracker.fetch(NUMBER)).resolves.toMatchObject({ status: 'delivered' });
    await expect(tracker(json(missing, 404)).tracker.fetch(NUMBER)).rejects.toMatchObject({ kind: 'not_found' });
    const { fetcher } = tracker(json(missing, 404));
    await expect(adapter(environment(fetcher)).recognize!(NUMBER)).resolves.toEqual({ known: false });
  });

  it('reads blocked, limited and moved answers', async () => {
    await expect(tracker(json('<html><title>Just a moment...</title></html>', 403)).tracker.fetch(NUMBER)).rejects.toMatchObject({ kind: 'challenge' });
    await expect(tracker(json('{}', 429)).tracker.fetch(NUMBER)).rejects.toMatchObject({ kind: 'rate_limited' });
    await expect(tracker(json('<html></html>', 404)).tracker.fetch(NUMBER)).rejects.toMatchObject({ kind: 'transport' });
    await expect(tracker(json('{"error":"x"}', 500)).tracker.fetch(NUMBER)).rejects.toMatchObject({ kind: 'transport' });
  });
});
