import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { adapter, LOOKUP, PAGE } from './adapter.js';
import { parseConwestReply } from './parser.js';

// The synthetic reply's number.
const SAMPLE = 'CWZZ2024000017';

type Scan = { status: string | null; acceptTime: string | null; acceptStation: string | null };
type Reply = { code: number; message?: string; data: Record<string, Scan[]> };

const raw = (name: string) => readFileSync(new URL(`./fixtures/${name}.json`, import.meta.url), 'utf8');
const changed = (change: (scans: Scan[]) => Scan[] | void): string => {
  const reply = JSON.parse(raw('found')) as Reply;
  reply.data[SAMPLE] = change(reply.data[SAMPLE]!) ?? reply.data[SAMPLE]!;
  return JSON.stringify(reply);
};
// The number in the not-found reply's message: a public China Post sample.
const UNKNOWN = /[A-Z]{2}\d{9}[A-Z]{2}/.exec((JSON.parse(raw('not-found')) as Reply).message!)![0];
const json = (body: string, status = 200) => new Response(body, { status, headers: { 'Content-Type': 'application/json;charset=UTF-8' } });
const carrier = (fetcher: typeof fetch) => adapter({ fetcher, recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });

describe('Conwest Logistics HTTP adapter', () => {
  it('posts the number alone, as the tracking box does, and reads the parcel’s scans newest first, staged by their codes', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(json(raw('found')));
    const result = await carrier(fetcher).track({ number: ` ${SAMPLE.toLowerCase()} ` });
    expect(fetcher).toHaveBeenCalledTimes(1);
    const [url, init] = fetcher.mock.calls[0]!;
    expect(String(url)).toBe(LOOKUP);
    expect(init).toMatchObject({ method: 'POST', redirect: 'manual' });
    expect(new Headers(init!.headers).get('referer')).toBe(PAGE);
    expect(new Headers(init!.headers).get('content-type')).toBe('application/json;charset=UTF-8');
    expect(JSON.parse(String(init!.body))).toEqual({ id: SAMPLE });
    expect(result).toMatchObject({ status: 'delivered', current_stage: 'delivered', current_stage_source: 'carrier_map',
      last_status_text: 'Example delivery', last_update: null, last_update_local: '2024-03-20T11:05:00' });
    expect(result.events!.map((event) => [event.local_time, event.provider_code, event.description, event.stage])).toEqual([
      ['2024-03-20T11:05:00', 'YQS', 'Example delivery', 'delivered'],
      ['2024-03-18T08:30:00', 'YSZ', 'Example hand-over', 'in_transit'],
      ['2024-03-15T22:10:00', 'YZC', 'Example departure', 'in_transit'],
      ['2024-03-14T16:42:05', 'YCJ', 'Example notice', 'registered'],
    ]);
    expect(result.events!.every((event) => event.time === undefined)).toBe(true);
  });

  it('stages a scan of another code by its wording, and lets the newest staged scan lead', () => {
    const relayed = changed((scans) => { scans[0] = { status: 'XX', acceptTime: '2024-03-21 09:00:00', acceptStation: 'Out for delivery' }; });
    expect(parseConwestReply(relayed, SAMPLE)).toMatchObject({ current_stage: 'out_for_delivery', current_stage_source: expect.stringMatching(/^wording/) });
    const unread = changed((scans) => [{ status: 'XX', acceptTime: '2024-03-21 09:00', acceptStation: 'Example notice' }, ...scans.slice(1)]);
    expect(parseConwestReply(unread, SAMPLE)).toMatchObject({ current_stage: 'in_transit', last_status_text: 'Example notice',
      last_update_local: '2024-03-21T09:00:00' });
    const alone = changed(() => [{ status: null, acceptTime: '2024-03-21 09:00:00', acceptStation: 'Example notice' }]);
    expect(parseConwestReply(alone, SAMPLE)).toMatchObject({ status: 'unknown' });
    expect(parseConwestReply(alone, SAMPLE)).not.toHaveProperty('current_stage');
  });

  it('reads the tracker’s unknown-number answer as not found, and anything else as inconclusive, a challenge or unreadable', async () => {
    expect(() => parseConwestReply(raw('not-found'), UNKNOWN)).toThrow(expect.objectContaining({ kind: 'not_found' }));
    // An answer for another number says nothing of this one.
    expect(() => parseConwestReply(raw('not-found'), SAMPLE)).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    expect(() => parseConwestReply(raw('found'), 'CWZZ2024000025')).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    expect(() => parseConwestReply('{"code":500,"message":"Example error"}', SAMPLE)).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    expect(() => parseConwestReply(changed(() => []), SAMPLE)).toThrow(expect.objectContaining({ kind: 'indeterminate', reason: 'listed' }));
    expect(() => parseConwestReply('<html>captcha</html>', SAMPLE)).toThrow(expect.objectContaining({ kind: 'challenge' }));
    expect(() => parseConwestReply('<html></html>', SAMPLE)).toThrow(expect.objectContaining({ kind: 'schema' }));
    expect(() => parseConwestReply('{"code":200,"data":{}}', SAMPLE)).toThrow(expect.objectContaining({ kind: 'schema' }));
    expect(() => parseConwestReply(changed((scans) => { scans[0]!.acceptTime = '2024-02-30 10:00:00'; }), SAMPLE))
      .toThrow(expect.objectContaining({ kind: 'schema' }));
    await expect(carrier(vi.fn<typeof fetch>().mockResolvedValue(json(raw('not-found')))).recognize!(UNKNOWN)).resolves.toEqual({ known: false });
    await expect(carrier(vi.fn<typeof fetch>()).track({ number: 'ABCDEF' })).rejects.toMatchObject({ kind: 'invalid_input' });
    await expect(carrier(vi.fn<typeof fetch>()).track({ number: `${SAMPLE},CWZZ2024000025` })).rejects.toMatchObject({ kind: 'invalid_input' });
    for (const [status, kind] of [[404, 'transport'], [302, 'transport'], [403, 'challenge'], [429, 'rate_limited']] as const) {
      await expect(carrier(vi.fn<typeof fetch>().mockResolvedValue(json('', status))).track({ number: SAMPLE })).rejects.toMatchObject({ kind });
    }
  });
});
