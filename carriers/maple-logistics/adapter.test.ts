import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { carrierIdFromName } from '../../core/catalog/hints.js';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { discoverActionId, lookupActionId, MAX_CHUNKS, pageChunks } from './action.js';
import { adapter, MAPLE_ACTION, MAPLE_PAGE, MapleTracker } from './adapter.js';
import { normalizeMapleNumber, parseMapleHistory, readActionReply } from './parser.js';
import { mapleStage, statusMap } from './status.js';

// The first sample on TrackShip's Maple Logistics page; another number, made up, for answers about a number not held.
const NUMBER = '890039832460';
const OTHER = '123456789012';
const NEW_ACTION = '40aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';
const bytes = (name: string) => new Uint8Array(readFileSync(new URL(`./fixtures/${name}`, import.meta.url)));
const text = (name: string) => readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8');
const component = (body: BodyInit, status = 200) => new Response(body, { status, headers: { 'content-type': 'text/x-component' } });
const found = () => readActionReply(bytes('found.rsc'), 'text/x-component') as { barcode12: string; history: Record<string, unknown>[] };

describe('Maple Logistics numbers', () => {
  it('takes the company’s names and refuses what is no number of its own', () => {
    for (const name of ['Maple Logistics', '便利帶', '台灣便利物流']) expect(carrierIdFromName(name), name).toBe('maple-logistics');
    expect(normalizeMapleNumber(' 8900-3983-2460 ')).toBe(NUMBER);
    expect(normalizeMapleNumber('8900398324')).toBe('8900398324');
    for (const number of ['1', '890039832', '8900398324601', 'MAPLE12345', 'https://example.invalid/x']) {
      expect(() => normalizeMapleNumber(number), number).toThrow(expect.objectContaining({ kind: 'invalid_input' }));
    }
  });
});

describe('Maple Logistics server action', () => {
  it('reads the action’s id from the page’s chunks, bound to the history lookup only', async () => {
    const chunks = pageChunks(text('page.html'), MAPLE_PAGE);
    expect(chunks.length).toBeGreaterThan(5);
    expect(chunks.every((url) => url.startsWith('https://www.25431010.tw/_next/static/chunks/') && !url.includes('turbopack-'))).toBe(true);
    expect(lookupActionId(text('view-chunk.js'))).toBe(MAPLE_ACTION);
    expect(lookupActionId(text('view-chunk.js').replace('"checkHistory")', '"checkOther")'))).toBeUndefined();
    const read = vi.fn(async (url: string) => (url.endsWith('/25vujpqlni6iy.js') ? text('view-chunk.js') : 'self.chunk=1'));
    await expect(discoverActionId(text('page.html'), MAPLE_PAGE, read)).resolves.toBe(MAPLE_ACTION);
    expect(read.mock.calls.length).toBeLessThanOrEqual(MAX_CHUNKS);
    // The last chunks are read first, and no more than MAX_CHUNKS.
    const none = vi.fn(async () => 'self.chunk=1');
    await expect(discoverActionId(text('page.html'), MAPLE_PAGE, none)).resolves.toBeUndefined();
    expect(none).toHaveBeenCalledTimes(Math.min(MAX_CHUNKS, chunks.length));
    expect(none.mock.calls[0]).toEqual([chunks.at(-1)]);
  });

  it('calls the action with the number alone, as the page does', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(component(bytes('found.rsc')));
    const recorder = { ...NOOP_RECORDER, step: vi.fn(), lookup: vi.fn() };
    const result = await new MapleTracker({ fetcher, recorder, userAgent: 'SyntheticHost/1.0' }).fetch(NUMBER, { budgetMs: 5000 });
    expect(result.current_stage).toBe('delivered');
    expect(fetcher).toHaveBeenCalledOnce();
    const [url, init] = fetcher.mock.calls[0]!;
    expect(String(url)).toBe(MAPLE_PAGE);
    expect(init).toMatchObject({ method: 'POST', redirect: 'manual', signal: expect.any(AbortSignal), body: JSON.stringify([NUMBER]),
      headers: { 'Next-Action': MAPLE_ACTION, Accept: 'text/x-component', 'User-Agent': 'SyntheticHost/1.0' } });
    expect(recorder.step).toHaveBeenCalledWith(expect.objectContaining({ carrier: 'maple-logistics', step: 'direct', outcome: 'ok' }));
  });

  it('reads the action id anew when the tracker no longer knows it, and keeps the new one', async () => {
    const fetcher = vi.fn<typeof fetch>(async (input, init) => {
      const url = String(input);
      if (init?.method === 'POST') {
        const action = (init.headers as Record<string, string>)['Next-Action'];
        return action === NEW_ACTION ? component(bytes('found.rsc'))
          : new Response('<!DOCTYPE html><html></html>', { status: 404, headers: { 'content-type': 'text/html', 'x-nextjs-action-not-found': '1' } });
      }
      if (url === MAPLE_PAGE) return new Response(text('page.html'), { headers: { 'content-type': 'text/html' } });
      if (url.endsWith('/25vujpqlni6iy.js')) return new Response(text('view-chunk.js').replace(MAPLE_ACTION, NEW_ACTION));
      return new Response('self.chunk=1');
    });
    const recorder = { ...NOOP_RECORDER, step: vi.fn(), lookup: vi.fn() };
    const tracker = new MapleTracker({ fetcher, recorder });
    await expect(tracker.fetch(NUMBER, { budgetMs: 10_000 })).resolves.toMatchObject({ current_stage: 'delivered' });
    expect(recorder.step).toHaveBeenCalledWith(expect.objectContaining({ step: 'action', outcome: 'ok' }));
    fetcher.mockClear();
    await expect(tracker.fetch(NUMBER, { budgetMs: 10_000 })).resolves.toMatchObject({ current_stage: 'delivered' });
    expect(fetcher).toHaveBeenCalledOnce();
    expect((fetcher.mock.calls[0]![1]!.headers as Record<string, string>)['Next-Action']).toBe(NEW_ACTION);
  });

  it('reads the steps at their instants, newest first, staged by the carrier’s map', () => {
    const result = parseMapleHistory(found(), NUMBER);
    expect(result).toMatchObject({ status: 'delivered', current_stage: 'delivered', current_stage_source: 'carrier_map',
      last_status_text: '送件完成', last_update: '2024-09-30T06:43:08.000Z', expected_delivery: null });
    expect(result.events!.map(({ time, description, stage }) => [time, description, stage])).toEqual([
      ['2024-09-30T06:43:08.000Z', '送件完成', 'delivered'],
      ['2024-09-30T01:19:42.000Z', '配送送件', 'out_for_delivery'],
      ['2024-09-30T00:09:41.000Z', '到著進站', 'in_transit'],
      ['2024-09-27T19:21:55.000Z', '轉運站出站', 'in_transit'],
      ['2024-09-27T08:56:59.000Z', '集貨取件', 'accepted'],
    ]);
    expect(result).not.toHaveProperty('delivery_carrier');
    // The tracker also takes the barcode without its check digit, and answers with the whole barcode.
    expect(parseMapleHistory(found(), NUMBER.slice(0, 11)).events).toHaveLength(5);
  });

  it('names the other carrier after a hand-off only when the catalog knows it and the number is its own', () => {
    const reply = found();
    reply.history.push({ source: 'api', record_at: '2024-09-30T15:00:00.000+08:00', state: '轉配合廠商', barcode: '123456789012', outsource_company: 'Example Partner' });
    const unnamed = parseMapleHistory(reply, NUMBER);
    expect(unnamed.events![0]).toMatchObject({ description: '轉配合廠商' });
    expect(unnamed).not.toHaveProperty('delivery_carrier');
    // A made-up Chunghwa Post number, whose check digit holds.
    reply.history.at(-1)!.outsource_company = '中華郵政';
    reply.history.at(-1)!.barcode = 'RR123456785TW';
    expect(parseMapleHistory(reply, NUMBER)).toMatchObject({ delivery_carrier: 'chunghwa-post', delivery_tracking_number: 'RR123456785TW' });
    reply.history.at(-1)!.barcode = NUMBER;
    expect(parseMapleHistory(reply, NUMBER)).not.toHaveProperty('delivery_carrier');
  });

  it('reads a thrown action as inconclusive, never as not found', async () => {
    expect(() => readActionReply(bytes('unknown.rsc'), 'text/x-component')).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    const lookup = (body: BodyInit, init: ResponseInit) => new MapleTracker({ fetcher: vi.fn<typeof fetch>().mockResolvedValue(new Response(body, init)) })
      .fetch(OTHER, { budgetMs: 5000 });
    await expect(lookup(bytes('unknown.rsc'), { status: 500, headers: { 'content-type': 'text/x-component' } })).rejects.toMatchObject({ kind: 'indeterminate' });
    await expect(lookup('', { status: 429 })).rejects.toMatchObject({ kind: 'rate_limited' });
    await expect(lookup('<html><title>Just a moment...</title></html>', { status: 403, headers: { 'content-type': 'text/html' } }))
      .rejects.toMatchObject({ kind: 'challenge' });
    await expect(lookup('', { status: 302, headers: { location: '/' } })).rejects.toMatchObject({ kind: 'transport' });
    await expect(lookup('{}', { status: 200, headers: { 'content-type': 'application/json' } })).rejects.toMatchObject({ kind: 'schema' });
  });

  it('reads only the answer for the number asked, with its steps', () => {
    expect(() => parseMapleHistory(found(), OTHER)).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    expect(() => parseMapleHistory({ ...found(), history: [] }, NUMBER)).toThrow(expect.objectContaining({ name: 'NoHistoryError' }));
    expect(() => parseMapleHistory({ ...found(), history: 'none' }, NUMBER)).toThrow(expect.objectContaining({ kind: 'schema' }));
    const late = found();
    late.history[0]!.record_at = '2024-09-27 16:56:59';
    expect(() => parseMapleHistory(late, NUMBER)).toThrow(expect.objectContaining({ kind: 'schema' }));
    expect(() => readActionReply(new TextEncoder().encode('0:{"a":"$@1"}\n'), 'text/x-component')).toThrow(expect.objectContaining({ kind: 'schema' }));
  });

  it('retries only a request that fails to reach the site, and refuses what is no number without a request', async () => {
    const flaky = vi.fn<typeof fetch>().mockRejectedValueOnce(new TypeError('synthetic network'))
      .mockResolvedValueOnce(component(bytes('found.rsc')));
    await expect(new MapleTracker({ fetcher: flaky }).fetch(NUMBER, { budgetMs: 5000 })).resolves.toMatchObject({ current_stage: 'delivered' });
    expect(flaky).toHaveBeenCalledTimes(2);
    const fetcher = vi.fn<typeof fetch>();
    await expect(new MapleTracker({ fetcher }).fetch('1')).rejects.toMatchObject({ kind: 'invalid_input' });
    expect(fetcher).not.toHaveBeenCalled();
  });

  it('declares no recognition, and maps the states it has seen', () => {
    const made = adapter({ fetcher: vi.fn<typeof fetch>(), recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });
    expect(made).toMatchObject({ id: 'maple-logistics', steps: ['direct', 'action', 'retry'], recordsSteps: true });
    expect(made.recognize).toBeUndefined();
    expect(mapleStage('送件完成')).toBe('delivered');
    expect(statusMap.stage(null, '配送送件')).toBe('out_for_delivery');
    expect(statusMap.stage(null, '轉配合廠商')).toBeUndefined();
  });
});
