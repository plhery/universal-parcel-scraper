import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { viewerText } from '../../testing/viewerText.js';
import { jiyunameiAdapter, parseJiyunameiReply, type JiyunameiTenant } from './jiyunamei.js';

const fixture = (name: string) => readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8');
// A synthetic waybill in the layout the platform's tracking page reads, and the platform's answer for a made-up number.
const found = fixture('jiyunamei-found.json');
const missing = fixture('jiyunamei-not-found.json');
const tenant: JiyunameiTenant = { carrier: 'feihu-logistics', provider: 'Feihu Logistics', company: 'dgfhwl', port: 5902 };
type Row = Record<string, unknown>;
interface Reply { TabList: { Data: Row[] }[]; Tab58213?: unknown }
const edit = (change: (reply: Reply, summary: Row, history: Row[]) => void) => {
  const reply = JSON.parse(found) as Reply;
  change(reply, reply.TabList[0]!.Data[0]!, (reply.Tab58213 as { Data: Row[] }[])[0]!.Data);
  return JSON.stringify(reply);
};
const environment = (fetcher: typeof fetch) => ({ fetcher, recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });

describe('jiyunamei platform', () => {
  it('names the courier and the signer a row names, and the destination country', () => {
    const result = parseJiyunameiReply(edit((_reply, _summary, history) => history.unshift({ a: '2026-11-26 10:00', b: '', c: '快件已签收，签收人：张三' },
      { a: '2026-11-26 08:00', b: '', c: '快件正在派送中，派送员：李四，电话：13800000000' })), 'REF0000000017', tenant);
    expect(result).toMatchObject({ signed_by: '张三', courier_name: '李四', courier_phone: '13800000000', destination_country: 'US' });
    expect(viewerText(result)).not.toMatch(/张三|李四|13800000000/);
    // The country the parcel left from is no destination.
    const origin = edit((_reply, summary) => { summary.CountryEn = 'CHINA'; });
    expect(parseJiyunameiReply(origin, 'REF0000000017', tenant)).not.toHaveProperty('destination_country');
  });

  it('reads the history newest first, without repeats, with the waybill as canonical and the express that took the parcel over', () => {
    const result = parseJiyunameiReply(found, ' ref0000000017 ', tenant);
    expect(result.events?.map(({ local_time, description, location }) => [local_time, description, location])).toEqual([
      ['2026-11-25T16:30:00', 'Arrived at destination airport', 'Los Angeles'],
      ['2026-11-21T16:00:00', 'Departed from origin airport', 'Shenzhen'],
      ['2026-11-20T10:00:00', '货物已入库', '深圳'],
    ]);
    expect(result).toMatchObject({ status: 'in_transit', last_status_text: 'Arrived at destination airport', last_update: null,
      last_update_local: '2026-11-25T16:30:00', canonical_tracking_number: 'JYM0000000017',
      delivery_carrier: 'dhl-express', delivery_tracking_number: '1234567891' });
    expect(parseJiyunameiReply(found, 'JYM0000000017', tenant).canonical_tracking_number).toBeUndefined();
    expect(parseJiyunameiReply(found, '1234567891', tenant).canonical_tracking_number).toBe('JYM0000000017');
  });

  it('reads the time-and-words layout, an offset as an instant, and the latest status alone when there is no history', () => {
    const plain = edit((reply) => {
      reply.Tab58213 = [{ rsCount: 1000, Data: [{ time: '2026-11-26T09:15:00+08:00', context: 'Delivered' }, { time: '2026-11-25 16:30', context: 'In transit' }] }];
    });
    expect(parseJiyunameiReply(plain, 'JYM0000000017', tenant)).toMatchObject({ status: 'delivered', current_stage: 'delivered',
      last_update: '2026-11-26T01:15:00Z', delivered_at: '2026-11-26T01:15:00Z', events: [{ description: 'Delivered' }, { description: 'In transit' }] });
    const latestOnly = edit((reply) => { delete reply.Tab58213; });
    expect(parseJiyunameiReply(latestOnly, 'JYM0000000017', tenant).events).toEqual([
      expect.objectContaining({ local_time: '2026-11-25T16:30:00', description: 'Arrived at destination airport' })]);
    const bare = edit((reply, summary) => { delete reply.Tab58213; summary.trackLast = ''; });
    expect(() => parseJiyunameiReply(bare, 'JYM0000000017', tenant)).toThrow(expect.objectContaining({ name: 'NoHistoryError' }));
  });

  it('names the express only when its number is the express’s own', () => {
    const other = (Transit: string, NO3: string) => parseJiyunameiReply(edit((_, summary) => Object.assign(summary, { Transit, NO3 })), 'JYM0000000017', tenant);
    expect(other('香港DHL', '1234567891')).toMatchObject({ delivery_carrier: 'dhl-express' });
    expect(other('DHL', 'JYM0000000017').delivery_carrier).toBeUndefined();
    expect(other('EMS', '1234567891').delivery_carrier).toBeUndefined();
  });

  it('reads an empty id as not found, and a refusal, an unknown tenant or another number otherwise', () => {
    expect(() => parseJiyunameiReply(missing, 'TEST0000000001', tenant)).toThrow(expect.objectContaining({ kind: 'not_found' }));
    expect(() => parseJiyunameiReply(edit((_, summary) => { summary.CheckinID = 0; }), 'JYM0000000017', tenant))
      .toThrow(expect.objectContaining({ kind: 'not_found' }));
    expect(() => parseJiyunameiReply(found, 'TEST0000000001', tenant)).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    expect(() => parseJiyunameiReply(JSON.stringify({ success: false }), 'TEST0000000001', tenant)).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    expect(() => parseJiyunameiReply('{"Error":"Company设置错误"}', 'TEST0000000001', tenant)).toThrow(expect.objectContaining({ kind: 'transport' }));
  });

  it('refuses a browser check and replies it cannot read', () => {
    expect(() => parseJiyunameiReply('<html><title>Just a moment...</title></html>', 'JYM0000000017', tenant)).toThrow(expect.objectContaining({ kind: 'challenge' }));
    for (const body of ['<html></html>', '[]', JSON.stringify({ success: true, TabList: [] }),
      edit((_, summary) => { summary.CheckinID = 'x1'; }), edit((reply) => { reply.Tab58213 = {}; }),
      edit((_, __, history) => { history[0]!.a = '25/11/2026'; }), edit((_, __, history) => { history[0]!.a = '2026-02-30 10:00'; })]) {
      expect(() => parseJiyunameiReply(body, 'JYM0000000017', tenant), body.slice(0, 60)).toThrow(expect.objectContaining({ kind: 'schema' }));
    }
  });

  it('posts the number as a guest of the tenant, as its page does, and treats another HTTP answer as an unavailable tracker', async () => {
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async () => new Response(missing, { headers: { 'Content-Type': 'text/html; charset=UTF-8' } }));
    const tracker = jiyunameiAdapter(tenant)(environment(fetcher));
    await expect(tracker.track({ number: 'TEST0000000001' })).rejects.toMatchObject({ kind: 'not_found' });
    await expect(tracker.recognize!('TEST0000000001')).resolves.toEqual({ known: false });
    const [url, init] = fetcher.mock.calls[0]!;
    expect(String(url)).toBe('http://dgfhwl.jiyunamei.com:5902/ashx/a3.ashx');
    expect(init).toMatchObject({ method: 'POST', body: 'module=Track&method=query&guest=1&Company=dgfhwl&NOS=TEST0000000001&dataType=json' });
    expect(init!.headers).toMatchObject({ 'X-Requested-With': 'XMLHttpRequest', Referer: 'http://dgfhwl.jiyunamei.com:5902/track/ViewTrack' });
    const moved = vi.fn<typeof fetch>().mockResolvedValue(new Response('', { status: 302, headers: { Location: '/login' } }));
    await expect(jiyunameiAdapter(tenant)(environment(moved)).track({ number: 'JYM0000000017' })).rejects.toMatchObject({ kind: 'transport' });
  });
});
