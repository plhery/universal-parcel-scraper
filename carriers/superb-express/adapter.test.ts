import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { viewerText } from '../../testing/viewerText.js';
import { adapter, LOOKUP, PAGE } from './adapter.js';
import { parseSuperbReply } from './parser.js';

// The synthetic reply's number.
const SAMPLE = 'SZZ2024000017';

type Scan = { time: string | null; context: string | null };
type Parcel = { origin: string; destination: string; data: Scan[] | Record<string, Scan> };
type Reply = { code: number; list: Record<string, Parcel> };

const raw = (name: string) => readFileSync(new URL(`./fixtures/${name}.json`, import.meta.url), 'utf8');
const changed = (change: (parcel: Parcel & { data: Scan[] }) => void): string => {
  const reply = JSON.parse(raw('found')) as Reply;
  change(reply.list[SAMPLE] as Parcel & { data: Scan[] });
  return JSON.stringify(reply);
};
// The number in the not-found reply: a public China Post sample.
const UNKNOWN = Object.keys((JSON.parse(raw('not-found')) as Reply).list)[0]!;
const html = (body: string, status = 200) => new Response(body, { status, headers: { 'Content-Type': 'text/html; charset=UTF-8' } });
const carrier = (fetcher: typeof fetch) => adapter({ fetcher, recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });
const form = (init: RequestInit | undefined) => Object.fromEntries(new URLSearchParams(String(init?.body)));

describe('Superb Express HTTP adapter', () => {
  it('posts the number alone, as the tracking page does, and reads the parcel’s scans newest first', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(html(raw('found')));
    const result = await carrier(fetcher).track({ number: ` ${SAMPLE.toLowerCase()} ` });
    expect(fetcher).toHaveBeenCalledTimes(1);
    const [url, init] = fetcher.mock.calls[0]!;
    expect(String(url)).toBe(LOOKUP);
    expect(init).toMatchObject({ method: 'POST', redirect: 'manual' });
    expect(new Headers(init!.headers).get('referer')).toBe(PAGE);
    expect(form(init)).toEqual({ tracking_code: SAMPLE });
    expect(result).toMatchObject({ status: 'delivered', current_stage: 'delivered', last_status_text: '已签收', last_update: null,
      last_update_local: '2024-03-20T11:05:00', destination_country: 'CN' });
    expect(result.events!.map((event) => [event.local_time, event.description, event.stage])).toEqual([
      ['2024-03-20T11:05:00', '已签收', 'delivered'],
      ['2024-03-18T08:30:00', '清关完成', 'in_transit'],
      ['2024-03-15T22:10:00', '快件已从法兰克福发出', 'in_transit'],
      ['2024-03-14T16:42:05', 'Picked up', 'accepted'],
    ]);
    expect(result.events!.every((event) => event.time === undefined)).toBe(true);
  });

  it('reads scans listed as an object, keeps the courier’s contact details and lets the newest staged scan lead', () => {
    const keyed = changed((parcel) => {
      (parcel as Parcel).data = Object.fromEntries(parcel.data.map((row, index) => [String(index), row]));
    });
    expect(parseSuperbReply(keyed, SAMPLE).events).toHaveLength(4);
    const contact = changed((parcel) => { parcel.data[0]!.context = '已签收，签收人：本人，投递员：示例'; });
    expect(parseSuperbReply(contact, SAMPLE).events![0]).toMatchObject({ description: '已签收，签收人：本人，投递员：示例', stage: 'delivered' });
    const bracketed = changed((parcel) => {
      parcel.data[0]!.context = '您的快件已妥收【本人签收，示例甲】，如有疑问请电联快递员【示例乙，电话：13800000000】，期待再次为您服务';
      parcel.data[1]!.context = '快件正在派送中，请耐心等待，保持电话畅通，准备签收，如有疑问请电联快递员【示例乙，電話：13800000000】';
    });
    expect(parseSuperbReply(bracketed, SAMPLE).events!.slice(0, 2)).toMatchObject([
      { description: '您的快件已妥收【本人签收，示例甲】，如有疑问请电联快递员【示例乙，电话：13800000000】', stage: 'delivered' },
      { description: '快件正在派送中，保持电话畅通，准备签收，如有疑问请电联快递员【示例乙，電話：13800000000】', stage: 'out_for_delivery' }]);
    expect(parseSuperbReply(bracketed, SAMPLE)).toMatchObject({ signed_by: '示例甲', courier_name: expect.any(String), courier_phone: expect.any(String) });
    expect(viewerText(parseSuperbReply(bracketed, SAMPLE))).not.toContain('示例甲');
    const unstaged = changed((parcel) => { parcel.data[0]!.context = 'Example notice'; });
    expect(parseSuperbReply(unstaged, SAMPLE)).toMatchObject({ current_stage: 'in_transit', last_status_text: 'Example notice' });
    const nothing = changed((parcel) => { parcel.data = [{ time: '2024-03-15 22:10', context: 'Example notice' }]; });
    expect(parseSuperbReply(nothing, SAMPLE)).toMatchObject({ status: 'unknown', last_update_local: '2024-03-15T22:10:00' });
    expect(parseSuperbReply(nothing, SAMPLE)).not.toHaveProperty('current_stage');
    const elsewhere = changed((parcel) => { parcel.destination = '阿塞拜疆'; });
    expect(parseSuperbReply(elsewhere, SAMPLE)).toMatchObject({ destination_country_name: '阿塞拜疆' });
    expect(parseSuperbReply(changed((parcel) => { parcel.destination = 'Germany'; }), SAMPLE)).toMatchObject({ destination_country: 'DE' });
  });

  it('reads the tracker’s unknown-number answer as not found, and anything else as inconclusive, a challenge or unreadable', async () => {
    expect(() => parseSuperbReply(raw('not-found'), UNKNOWN)).toThrow(expect.objectContaining({ kind: 'not_found' }));
    // An answer for another number, or without the number asked, says nothing of this one.
    expect(() => parseSuperbReply(raw('found'), 'SZZ2024000025')).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    expect(() => parseSuperbReply(raw('not-found'), SAMPLE)).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    expect(() => parseSuperbReply('{"message":"fail","code":100}', SAMPLE)).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    expect(() => parseSuperbReply(`{"code":200,"list":{"${SAMPLE}":"Example message"}}`, SAMPLE)).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    expect(() => parseSuperbReply('{"code":500}', SAMPLE)).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    expect(() => parseSuperbReply(changed((parcel) => { parcel.data = []; }), SAMPLE)).toThrow(expect.objectContaining({ kind: 'indeterminate', reason: 'listed' }));
    expect(() => parseSuperbReply('<html>captcha</html>', SAMPLE)).toThrow(expect.objectContaining({ kind: 'challenge' }));
    expect(() => parseSuperbReply('<html></html>', SAMPLE)).toThrow(expect.objectContaining({ kind: 'schema' }));
    expect(() => parseSuperbReply('{"code":200,"list":{}}', SAMPLE)).toThrow(expect.objectContaining({ kind: 'schema' }));
    expect(() => parseSuperbReply(changed((parcel) => { parcel.data[0]!.time = '2024-02-30 10:00:00'; }), SAMPLE))
      .toThrow(expect.objectContaining({ kind: 'schema' }));
    await expect(carrier(vi.fn<typeof fetch>().mockResolvedValue(html(raw('not-found')))).recognize!(UNKNOWN)).resolves.toEqual({ known: false });
    await expect(carrier(vi.fn<typeof fetch>()).track({ number: 'ABCDEF' })).rejects.toMatchObject({ kind: 'invalid_input' });
    await expect(carrier(vi.fn<typeof fetch>()).track({ number: `${SAMPLE},SZZ2024000025` })).rejects.toMatchObject({ kind: 'invalid_input' });
    for (const [status, kind] of [[404, 'transport'], [302, 'transport'], [403, 'challenge'], [429, 'rate_limited']] as const) {
      await expect(carrier(vi.fn<typeof fetch>().mockResolvedValue(html('', status))).track({ number: SAMPLE })).rejects.toMatchObject({ kind });
    }
  });
});
