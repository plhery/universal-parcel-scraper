import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { adapter, LOOKUP } from './adapter.js';
import { normalizeParceljetNumber, parseParceljetReply } from './parser.js';

const fixture = (name: string) => readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8');
const found = fixture('found.json');
const missing = fixture('not-found.json');
const FOUND = 'PJ00000000025', UNKNOWN = 'PJ00000000017';
const record = (JSON.parse(found) as { data: Record<string, unknown> }).data;
const withRecord = (changes: Record<string, unknown>) => JSON.stringify({ code: 0, message: 'success', data: { ...record, ...changes } });
const json = (body: string, init: ResponseInit = {}) => new Response(body, { ...init, headers: { 'Content-Type': 'application/json' } });
const environment = (fetcher: typeof fetch) => ({ fetcher, recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });

describe('Parceljet numbers', () => {
  it('sends a number in upper case without spaces', () => {
    expect(normalizeParceljetNumber(' pj 0000-0017 ')).toBe('PJ0000-0017');
    for (const other of ['', 'PJ1', '-PJ0001', 'PJ/0001', 'P'.repeat(41)]) {
      expect(() => normalizeParceljetNumber(other), other).toThrow('4 to 40 letters');
    }
  });
});

describe('Parceljet replies', () => {
  it('reads the rows newest first as wall clocks, the latest at its place', () => {
    const result = parseParceljetReply(found, FOUND);
    expect(result.events!.map(({ local_time, description, location, stage }) => [local_time, description, location, stage])).toEqual([
      ['2026-03-12T14:20:00', 'Delivered', 'Osaka', 'delivered'],
      ['2026-03-12T08:05:00', 'Out for delivery', undefined, 'out_for_delivery'],
      ['2026-03-10T19:30:00', 'Import customs clearance completed', undefined, 'in_transit'],
      ['2026-03-08T23:10:00', 'Departed from origin airport', undefined, 'in_transit'],
      ['2026-03-07T10:00:00', 'Shipment received at Guangzhou warehouse', undefined, 'accepted'],
    ]);
    expect(result).toMatchObject({ status: 'delivered', current_stage: 'delivered', last_status_text: 'Delivered',
      last_update: null, last_update_local: '2026-03-12T14:20:00', expected_delivery: null });
  });

  it('reads a record without rows by its latest row, a list of records, and one without either as listed', () => {
    expect(parseParceljetReply(withRecord({ details: [] }), FOUND).events).toEqual([
      expect.objectContaining({ local_time: '2026-03-12T14:20:00', description: 'Delivered', location: 'Osaka' })]);
    expect(parseParceljetReply(JSON.stringify({ code: 0, data: [{ ...record, serviceBillNo: 'pj00000000025' }] }), FOUND)).toMatchObject({ current_stage: 'delivered' });
    expect(() => parseParceljetReply(withRecord({ details: [], ctrackNewComment: null, ctrackNewTime: null }), FOUND))
      .toThrow(expect.objectContaining({ name: 'NoHistoryError', reason: 'listed' }));
  });

  it('reads the tracker’s message for a number it does not hold as not found', () => {
    expect(() => parseParceljetReply(missing, UNKNOWN)).toThrow(expect.objectContaining({ kind: 'not_found' }));
  });

  it('keeps other messages, compressed replies and another number’s record apart from a missing parcel', () => {
    for (const body of [JSON.stringify({ code: 500, message: '跟踪单号不能为空！', data: null }), JSON.stringify({ code: 500, message: '系统繁忙', data: null }),
      JSON.stringify({ code: 0, data: null, gzip: true, gzipData: 'H4sI' }), JSON.stringify({ code: 0, data: null }),
      withRecord({ serviceBillNo: 'PJ00000000033' }), withRecord({ serviceBillNo: undefined })]) {
      expect(() => parseParceljetReply(body, FOUND), body.slice(0, 60)).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    }
  });

  it('refuses replies it cannot read', () => {
    for (const body of ['<html></html>', '[]', withRecord({ details: {} }), withRecord({ details: ['x'] }),
      withRecord({ details: [{ ctrackTime: '12 March', ctrackComment: 'Delivered' }] }), withRecord({ details: [{ ctrackTime: '2026-03-12 14:20:00' }] })]) {
      expect(() => parseParceljetReply(body, FOUND), body.slice(0, 60)).toThrow(expect.objectContaining({ kind: 'schema' }));
    }
  });
});

describe('Parceljet tracking adapter', () => {
  it('posts the number as the page does and reads the tracker’s answer', async () => {
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async (_url, init) =>
      json(String(init?.body).includes(FOUND) ? found : missing));
    const tracker = adapter(environment(fetcher));
    await expect(tracker.track({ number: FOUND.toLowerCase() })).resolves.toMatchObject({ current_stage: 'delivered' });
    expect(fetcher.mock.calls[0]![0]).toBe(LOOKUP);
    expect(JSON.parse(String(fetcher.mock.calls[0]![1]!.body))).toMatchObject({ t: expect.any(Number), serviceBillNo: FOUND });
    await expect(tracker.track({ number: UNKNOWN })).rejects.toMatchObject({ kind: 'not_found' });
    await expect(tracker.recognize!(UNKNOWN)).resolves.toEqual({ known: false });
    expect(tracker).toMatchObject({ id: 'parceljet', recordsSteps: true, steps: ['direct', 'retry'] });
    await expect(tracker.track({ number: 'P1' })).rejects.toMatchObject({ kind: 'invalid_input' });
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
