import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { adapter, LOOKUP, PAGE } from './adapter.js';
import { parseEmoleReply } from './parser.js';

// The synthetic reply's number.
const SAMPLE = '9990000017';

type Scan = { description: string | null; place: string | null; date: string | null; time: string | null };
type Reply = Record<string, unknown> & { status: number | string; statuses: Scan[] };

const raw = (name: string) => readFileSync(new URL(`./fixtures/${name}.json`, import.meta.url), 'utf8');
const changed = (change: (reply: Reply) => void): string => {
  const reply = JSON.parse(raw('found')) as Reply;
  change(reply);
  return JSON.stringify(reply);
};
const json = (body: string, status = 200) => new Response(body, { status, headers: { 'Content-Type': 'application/json' } });
const carrier = (fetcher: typeof fetch) => adapter({ fetcher, recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });

describe('Emole Express HTTP adapter', () => {
  it('asks for the number as the tracking page does, in English, and reads the parcel’s scans newest first', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(json(raw('found')));
    const result = await carrier(fetcher).track({ number: ` ${SAMPLE} ` });
    expect(fetcher).toHaveBeenCalledTimes(1);
    const [url, init] = fetcher.mock.calls[0]!;
    expect(String(url)).toBe(`${LOOKUP}?number=${SAMPLE}&locale=en`);
    expect(init).toMatchObject({ method: 'GET', redirect: 'manual' });
    expect(new Headers(init!.headers).get('referer')).toBe(PAGE);
    expect(result).toMatchObject({ status: 'delivered', current_stage: 'delivered', current_stage_source: 'carrier_map',
      last_status_text: 'Delivered', last_update: null, last_update_local: '2024-03-20T11:05:00' });
    expect(result.events!.map((event) => [event.local_time, event.description, event.location, event.stage])).toEqual([
      ['2024-03-20T11:05:00', 'Delivered', 'Example City', 'delivered'],
      ['2024-03-20T07:40:00', 'Out for delivery', 'Example City', 'out_for_delivery'],
      ['2024-03-18T08:30:00', 'Arrived at the depot', 'Example Depot', 'in_transit'],
      ['2024-03-14T16:42:00', 'Picked up', 'Example Town', 'accepted'],
    ]);
    expect(result.events!.every((event) => event.time === undefined)).toBe(true);
    // The recipient is not kept.
    expect(JSON.stringify(result)).not.toContain('Recipient');
  });

  it('lets the parcel’s status lead, the newest staged scan stand for a status the page does not name, and reads either date order', () => {
    expect(parseEmoleReply(changed((reply) => { reply.status = 5; }), SAMPLE)).toMatchObject({ current_stage: 'exception', current_stage_source: 'carrier_map' });
    expect(parseEmoleReply(changed((reply) => { reply.status = '6'; }), SAMPLE)).toMatchObject({ current_stage: 'returned' });
    expect(parseEmoleReply(changed((reply) => { reply.status = 9; }), SAMPLE)).toMatchObject({ current_stage: 'delivered',
      current_stage_source: expect.stringMatching(/^wording/) });
    const oldestFirst = changed((reply) => {
      reply.statuses = [...reply.statuses].reverse().map((scan) => ({ ...scan, date: scan.date!.split('-').reverse().join('.') }));
    });
    expect(parseEmoleReply(oldestFirst, SAMPLE).events!.map((event) => event.local_time)).toEqual([
      '2024-03-20T11:05:00', '2024-03-20T07:40:00', '2024-03-18T08:30:00', '2024-03-14T16:42:00',
    ]);
    const bare = changed((reply) => { reply.status = 2; reply.statuses = []; });
    expect(parseEmoleReply(bare, SAMPLE)).toMatchObject({ current_stage: 'in_transit', summary_only: true, events: [] });
    const nothing = changed((reply) => { reply.status = 9; reply.statuses = []; });
    expect(() => parseEmoleReply(nothing, SAMPLE)).toThrow(expect.objectContaining({ kind: 'indeterminate', reason: 'listed' }));
  });

  it('reads the tracker’s unknown-number answer as not found, and anything else as inconclusive, a challenge or unreadable', async () => {
    const replying = (body: string, status: number) => carrier(vi.fn<typeof fetch>().mockResolvedValue(json(body, status)));
    await expect(replying(raw('not-found'), 404).track({ number: SAMPLE })).rejects.toMatchObject({ kind: 'not_found' });
    await expect(replying(raw('not-found'), 404).recognize!(SAMPLE)).resolves.toEqual({ known: false });
    await expect(replying('{"error":"Example error"}', 404).track({ number: SAMPLE })).rejects.toMatchObject({ kind: 'indeterminate' });
    await expect(replying('{"error":"Example error"}', 400).track({ number: SAMPLE })).rejects.toMatchObject({ kind: 'indeterminate' });
    for (const [status, kind] of [[500, 'transport'], [302, 'transport'], [403, 'challenge'], [429, 'rate_limited']] as const) {
      await expect(replying('', status).track({ number: SAMPLE })).rejects.toMatchObject({ kind });
    }
    expect(() => parseEmoleReply(changed((reply) => { reply.trackingNumber = '9990000025'; }), SAMPLE)).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    expect(parseEmoleReply(changed((reply) => { reply.trackingNumber = SAMPLE; }), SAMPLE)).toMatchObject({ current_stage: 'delivered' });
    expect(() => parseEmoleReply('<html>Just a moment...</html>', SAMPLE)).toThrow(expect.objectContaining({ kind: 'challenge' }));
    expect(() => parseEmoleReply('<html></html>', SAMPLE)).toThrow(expect.objectContaining({ kind: 'schema' }));
    expect(() => parseEmoleReply('{"status":4}', SAMPLE)).toThrow(expect.objectContaining({ kind: 'schema' }));
    expect(() => parseEmoleReply(changed((reply) => { reply.statuses[0]!.date = '2024-02-30'; }), SAMPLE)).toThrow(expect.objectContaining({ kind: 'schema' }));
    expect(() => parseEmoleReply(changed((reply) => { reply.statuses[0]!.time = 'noon'; }), SAMPLE)).toThrow(expect.objectContaining({ kind: 'schema' }));
    await expect(carrier(vi.fn<typeof fetch>()).track({ number: 'ABC1234567' })).rejects.toMatchObject({ kind: 'invalid_input' });
    await expect(carrier(vi.fn<typeof fetch>()).track({ number: '12345678901' })).rejects.toMatchObject({ kind: 'invalid_input' });
  });
});
