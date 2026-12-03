import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { adapter, LOOKUP, PAGE } from './adapter.js';
import { parseBricsReply } from './parser.js';

// The synthetic reply's number.
const SAMPLE = 'BRZZ2024000017';

type Track = { time: string | null; desc: string | null; descEn: string | null; location: string | null };
type Result = Record<string, unknown> & { orderNo: string; summary: Record<string, unknown>; tracks: Track[] };
type Reply = { ok: boolean; msg?: string; results: Result[] };

const raw = (name: string) => readFileSync(new URL(`./fixtures/${name}.json`, import.meta.url), 'utf8');
const changed = (change: (result: Result) => void): string => {
  const reply = JSON.parse(raw('found')) as Reply;
  change(reply.results[0]!);
  return JSON.stringify(reply);
};
// The number in the not-found reply: a public China Post sample.
const UNKNOWN = (JSON.parse(raw('not-found')) as Reply).results[0]!.orderNo;
const json = (body: string, status = 200) => new Response(body, { status, headers: { 'Content-Type': 'application/json; charset=utf-8' } });
const carrier = (fetcher: typeof fetch) => adapter({ fetcher, recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });

describe('Brics56 HTTP adapter', () => {
  it('asks for the number as the tracking page does and reads the parcel’s scans in English, newest first', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(json(raw('found')));
    const result = await carrier(fetcher).track({ number: ` ${SAMPLE.toLowerCase()} ` });
    expect(fetcher).toHaveBeenCalledTimes(1);
    const [url, init] = fetcher.mock.calls[0]!;
    expect(String(url)).toBe(`${LOOKUP}?lang=cn&no=${SAMPLE}`);
    expect(init).toMatchObject({ method: 'GET', redirect: 'manual' });
    expect(new Headers(init!.headers).get('referer')).toBe(PAGE);
    expect(result).toMatchObject({ status: 'delivered', current_stage: 'delivered', current_stage_source: 'carrier_map',
      last_status_text: 'Delivered', last_update: null, last_update_local: '2024-03-20T11:05:00' });
    expect(result.events!.map((event) => [event.local_time, event.description, event.original_description, event.location, event.stage])).toEqual([
      ['2024-03-20T11:05:00', 'Delivered', '已签收', 'Example City', 'delivered'],
      ['2024-03-18T08:30:00', 'Arrived at destination country', '到达巴西', 'Example Airport', 'in_transit'],
      ['2024-03-15T22:10:00', 'Flight departed', '航班已起飞', 'Example Airport', 'in_transit'],
      ['2024-03-14T16:42:05', 'Picked up', '已揽收', 'Shenzhen', 'accepted'],
    ]);
    expect(result.events!.every((event) => event.time === undefined)).toBe(true);
  });

  it('lets the newest staged scan lead unless the summary states a delivery, and reads a parcel listed by its summary alone', () => {
    const moving = changed((result) => {
      result.summary.status = '运输中';
      result.tracks = [{ time: '2024-03-21 09:00:00', desc: '派送中', descEn: 'Out for delivery', location: null }, ...result.tracks.slice(1)];
    });
    expect(parseBricsReply(moving, SAMPLE)).toMatchObject({ current_stage: 'out_for_delivery', current_stage_source: expect.stringMatching(/^wording/) });
    const chinese = changed((result) => { result.tracks = result.tracks.map((track) => ({ ...track, descEn: null })); });
    expect(parseBricsReply(chinese, SAMPLE).events![0]).toMatchObject({ description: '已签收', stage: 'delivered' });
    expect(parseBricsReply(chinese, SAMPLE).events![0]).not.toHaveProperty('original_description');
    const summary = changed((result) => { result.tracks = []; });
    expect(parseBricsReply(summary, SAMPLE)).toMatchObject({ current_stage: 'delivered',
      events: [expect.objectContaining({ local_time: '2024-03-20T11:05:00', description: 'Delivered', location: 'Example City' })] });
    const bare = changed((result) => { result.tracks = []; result.summary = { status: 'Entregue' }; });
    expect(parseBricsReply(bare, SAMPLE)).toMatchObject({ current_stage: 'delivered', summary_only: true, events: [] });
    const nothing = changed((result) => { result.tracks = []; result.summary = { status: 'Example status' }; });
    expect(() => parseBricsReply(nothing, SAMPLE)).toThrow(expect.objectContaining({ kind: 'indeterminate', reason: 'listed' }));
  });

  it('reads the tracker’s unknown-number answer as not found, and anything else as inconclusive, a challenge or unreadable', async () => {
    expect(() => parseBricsReply(raw('not-found'), UNKNOWN)).toThrow(expect.objectContaining({ kind: 'not_found' }));
    expect(() => parseBricsReply('{"ok":false,"msg":"notfound"}', SAMPLE)).toThrow(expect.objectContaining({ kind: 'not_found' }));
    // An answer for another number says nothing of this one.
    expect(() => parseBricsReply(raw('not-found'), SAMPLE)).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    expect(() => parseBricsReply(raw('found'), 'BRZZ2024000025')).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    expect(() => parseBricsReply('{"ok":false,"msg":"auth"}', SAMPLE)).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    expect(() => parseBricsReply(changed((result) => { result.ok = false; result.msg = 'error'; }), SAMPLE))
      .toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    expect(() => parseBricsReply('<html>captcha</html>', SAMPLE)).toThrow(expect.objectContaining({ kind: 'challenge' }));
    expect(() => parseBricsReply('<html></html>', SAMPLE)).toThrow(expect.objectContaining({ kind: 'schema' }));
    expect(() => parseBricsReply('{"ok":true,"results":[]}', SAMPLE)).toThrow(expect.objectContaining({ kind: 'schema' }));
    expect(() => parseBricsReply(changed((result) => { result.tracks[0]!.time = '2024-02-30 10:00:00'; }), SAMPLE))
      .toThrow(expect.objectContaining({ kind: 'schema' }));
    await expect(carrier(vi.fn<typeof fetch>().mockResolvedValue(json(raw('not-found')))).recognize!(UNKNOWN)).resolves.toEqual({ known: false });
    await expect(carrier(vi.fn<typeof fetch>()).track({ number: 'ABCDEF' })).rejects.toMatchObject({ kind: 'invalid_input' });
    await expect(carrier(vi.fn<typeof fetch>()).track({ number: `${SAMPLE},BRZZ2024000025` })).rejects.toMatchObject({ kind: 'invalid_input' });
    for (const [status, kind] of [[404, 'transport'], [302, 'transport'], [403, 'challenge'], [429, 'rate_limited']] as const) {
      await expect(carrier(vi.fn<typeof fetch>().mockResolvedValue(json('', status))).track({ number: SAMPLE })).rejects.toMatchObject({ kind });
    }
  });
});
