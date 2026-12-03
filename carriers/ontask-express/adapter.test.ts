import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { adapter, LOOKUP } from './adapter.js';
import { normalizeOntaskNumber, parseOntaskReply } from './parser.js';

const fixture = (name: string) => readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8');
const found = fixture('found.json');
const missing = fixture('not-found.json');
const FOUND = 'OT00000000025', UNKNOWN = 'OT00000000017';
const order = (JSON.parse(found) as { data: Record<string, unknown>[] }).data[0]!;
const withOrder = (changes: Record<string, unknown>) => JSON.stringify({ code: 200, msg: 'ok', data: [{ ...order, ...changes }] });
const json = (body: string, init: ResponseInit = {}) => new Response(body, { ...init, headers: { 'Content-Type': 'application/json' } });
const environment = (fetcher: typeof fetch) => ({ fetcher, recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });

describe('Ontask Express numbers', () => {
  it('sends a number in upper case without spaces', () => {
    expect(normalizeOntaskNumber(' ot 0000-0017 ')).toBe('OT0000-0017');
    for (const other of ['', 'OT1', '-OT0001', 'OT/0001', 'O'.repeat(41)]) {
      expect(() => normalizeOntaskNumber(other), other).toThrow('4 to 40 letters');
    }
  });
});

describe('Ontask Express replies', () => {
  it('reads the order’s scans newest first, without its proof images, dispatches or voyage', () => {
    const result = parseOntaskReply(found, FOUND);
    expect(result.events!.map(({ time, description, stage }) => [time, description, stage])).toEqual([
      ['2026-03-12T09:41:00.000Z', 'Delivered', 'delivered'],
      ['2026-03-11T06:20:00.000Z', 'Out for delivery', 'out_for_delivery'],
      ['2026-03-09T13:05:00.000Z', 'Customs clearance completed', 'in_transit'],
      ['2026-03-04T02:30:00.000Z', 'Departed from origin warehouse', 'in_transit'],
      ['2026-03-02T08:15:00.000Z', 'Received at Guangzhou warehouse', 'accepted'],
    ]);
    expect(result).toMatchObject({ status: 'delivered', current_stage: 'delivered', last_status_text: 'Delivered',
      last_update: '2026-03-12T09:41:00.000Z', expected_delivery: null });
    expect(JSON.stringify(result)).not.toMatch(/SYNTHETIC|example\.com|-1"/);
  });

  it('reads a time without an offset as a wall clock, and a Chinese wording when there is no English one', () => {
    const result = parseOntaskReply(withOrder({ trackList: [{ timeDot: '2026-03-02 08:15:00', processEn: '', processZh: '广州仓已收货' }] }), FOUND);
    expect(result.events).toEqual([expect.objectContaining({ local_time: '2026-03-02T08:15:00', description: '广州仓已收货' })]);
    expect(result).toMatchObject({ last_update: null, last_update_local: '2026-03-02T08:15:00' });
  });

  it('reads the tracker’s answer that it does not hold the number as not found, and a held order without scans as listed', () => {
    expect(() => parseOntaskReply(missing, UNKNOWN)).toThrow(expect.objectContaining({ kind: 'not_found' }));
    expect(() => parseOntaskReply(withOrder({ trackList: [] }), FOUND)).toThrow(expect.objectContaining({ name: 'NoHistoryError', reason: 'listed' }));
  });

  it('keeps a failed search and another number’s order apart from a missing parcel', () => {
    for (const body of [JSON.stringify({ code: 500, msg: 'error', data: null }), JSON.stringify({ code: 200, msg: 'ok', data: [] }),
      withOrder({ orderCode: '0T00000000033' }), withOrder({ orderCode: undefined })]) {
      expect(() => parseOntaskReply(body, FOUND), body.slice(0, 60)).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    }
  });

  it('refuses replies it cannot read', () => {
    for (const body of ['<html></html>', '[]', JSON.stringify({ code: 200, data: {} }), withOrder({ isExist: 'true' }), withOrder({ trackList: {} }),
      withOrder({ trackList: ['x'] }), withOrder({ trackList: [{ timeDot: '12 March', processEn: 'Delivered' }] }),
      withOrder({ trackList: [{ timeDot: '2026-03-12T09:41:00Z' }] })]) {
      expect(() => parseOntaskReply(body, FOUND), body.slice(0, 60)).toThrow(expect.objectContaining({ kind: 'schema' }));
    }
  });
});

describe('Ontask Express tracking adapter', () => {
  it('posts the number as the page does and reads the tracker’s answer', async () => {
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async (_url, init) =>
      json(String(init?.body).includes(FOUND) ? found : missing));
    const tracker = adapter(environment(fetcher));
    await expect(tracker.track({ number: FOUND.toLowerCase() })).resolves.toMatchObject({ current_stage: 'delivered' });
    expect(fetcher.mock.calls[0]![0]).toBe(LOOKUP);
    expect(fetcher.mock.calls[0]![1]).toMatchObject({ method: 'POST', body: JSON.stringify({ orderCodes: [FOUND] }) });
    await expect(tracker.track({ number: UNKNOWN })).rejects.toMatchObject({ kind: 'not_found' });
    await expect(tracker.recognize!(UNKNOWN)).resolves.toEqual({ known: false });
    expect(tracker).toMatchObject({ id: 'ontask-express', recordsSteps: true, steps: ['direct', 'retry'] });
    await expect(tracker.track({ number: 'O1' })).rejects.toMatchObject({ kind: 'invalid_input' });
  });

  it('keeps refusals, block pages and missing routes apart from a missing parcel', async () => {
    const answer = async (response: () => Response) => adapter(environment(vi.fn<typeof fetch>().mockImplementation(async () => response())))
      .track({ number: FOUND }, { budgetMs: 2000 }).catch((error: unknown) => error);
    expect(await answer(() => json('{"code":429}', { status: 429 }))).toMatchObject({ kind: 'rate_limited' });
    expect(await answer(() => new Response('<html>Attention Required! | Cloudflare</html>', { status: 403, headers: { 'Content-Type': 'text/html' } }))).toMatchObject({ kind: 'challenge' });
    expect(await answer(() => new Response('<html>Just a moment...</html>', { headers: { 'Content-Type': 'text/html' } }))).toMatchObject({ kind: 'challenge' });
    expect(await answer(() => new Response('<html><body>404 Not Found</body></html>', { status: 404, headers: { 'Content-Type': 'text/html' } }))).toMatchObject({ kind: 'transport' });
    expect(await answer(() => json('{"code":500}', { status: 500 }))).not.toMatchObject({ kind: 'not_found' });
    expect(await answer(() => json('{'))).toMatchObject({ kind: 'schema' });
  });
});
