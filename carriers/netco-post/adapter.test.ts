import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { carrierIdFromName } from '../../core/catalog/hints.js';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { discoverActionId, lookupActionId, pageChunks } from './action.js';
import { adapter, NETCO_ACTION, NETCO_PAGE, NetcoPostTracker } from './adapter.js';
import { actionResult, parseNetcoPost } from './parser.js';
import { netcoPostStage } from './status.js';
import { viewerText } from '../../testing/viewerText.js';

const bytes = (name: string) => new Uint8Array(readFileSync(new URL(`./fixtures/${name}`, import.meta.url)));
const found = bytes('found.txt');
const missing = bytes('not-found.txt');
const reply = actionResult(found) as { success: boolean; data: { Data: Record<string, unknown>[]; DataDetail: Record<string, unknown>[] } };
const withData = (data: Record<string, unknown>) => ({ success: true, data: { ...reply.data, ...data } });
const withWaybill = (fields: Record<string, unknown>) => withData({ Data: [{ ...reply.data.Data[0], ...fields }] });
const environment = (fetcher: typeof fetch) => ({ fetcher, recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });
const component = (body: Uint8Array, status = 200, headers: Record<string, string> = {}) =>
  new Response(body as BodyInit, { status, headers: { 'content-type': 'text/x-component', ...headers } });
const NUMBER = 'CRG000000001';
const PUBLIC = 'YT2621200705470145';
const NEW_ACTION = '40aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';
const PAGE = '<script src="/_next/static/chunks/aa11.js" async=""></script><script src="/_next/static/chunks/bb22.js" async=""></script>'
  + '<script src="https://other.example/_next/static/chunks/cc33.js"></script><script src="/_next/static/chunks/pp.js" nomodule=""></script>';
const CHUNK = `let G=(0,U.createServerReference)("${NEW_ACTION}",U.callServer,void 0,U.findSourceMapURL,"trackLading"),`
  + 'K=(0,U.createServerReference)("40bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",U.callServer,void 0,U.findSourceMapURL,"trackLadingByDO");';

describe('NETCO POST', () => {
  it('takes the firm’s names', () => {
    for (const name of ['NETCO POST', 'Netco', 'Netco Post']) expect(carrierIdFromName(name), name).toBe('netco-post');
  });

  it('stages the Vietnamese wordings by the page’s own words, a pickup that succeeded as accepted', () => {
    expect([
      'Giao hàng thành công', 'Phát thành công', 'Giao hàng không thành công', 'Chuyển hoàn', 'Đã hủy', 'Đang giao hàng',
      'Đã tiếp nhận', 'Lấy hàng thành công', 'Đang trên đường vận chuyển', 'Hoàn thành', 'Delivered', 'Xin chào',
    ].map((wording) => netcoPostStage(wording)?.stage ?? null)).toEqual([
      'delivered', 'delivered', 'failed_attempt', 'returned', 'exception', 'out_for_delivery',
      'accepted', 'accepted', 'in_transit', 'delivered', 'delivered', null,
    ]);
  });

  it('reads the scans newest first on their wall clocks, once each, with the waybill’s status, service and expected day', () => {
    const result = parseNetcoPost(reply, ' crg000000001 ');
    expect(result.events!.map(({ local_time, description, stage }) => [local_time, description, stage ?? null])).toEqual([
      ['2026-03-04T15:40:00', 'Giao hàng thành công', 'delivered'],
      ['2026-03-04T09:10:00', 'Đang giao hàng', 'out_for_delivery'],
      ['2026-03-04T06:30:00', 'Nhập kho', 'in_transit'],
      ['2026-03-02T20:05:00', 'Đang trên đường vận chuyển đến Hồ Chí Minh', 'in_transit'],
      ['2026-03-02T08:15:00', 'Đã tiếp nhận đơn hàng tại bưu cục Hà Nội', 'accepted'],
    ]);
    expect(result).toMatchObject({ status: 'delivered', current_stage: 'delivered', last_status_text: 'Giao hàng thành công',
      last_update: null, last_update_local: '2026-03-04T15:40:00', expected_delivery: null, service_name: 'Chuyển phát nhanh' });
    expect(result).toMatchObject({ receiver_name: 'Nguyễn Văn A', receiver_address: 'Example street, Example ward', weight_kg: 1.5 });
    expect(viewerText(result)).not.toMatch(/Nguyễn|Example street/);
  });

  it('keeps an offset a scan states, gives the expected day while the waybill moves, and lets a settled status stand over its scans', () => {
    const moving = parseNetcoPost(withData({
      Data: [{ ...reply.data.Data[0], StatusName: 'Đang trên đường', FinishDate: null }],
      DataDetail: [{ NoteCustomer: 'Nhập kho Hồ Chí Minh', DateTime: '2026-03-03T06:30:00+07:00' }],
    }), NUMBER);
    expect(moving).toMatchObject({ status: 'in_transit', last_update: '2026-03-02T23:30:00.000Z', expected_delivery: '2026-03-05' });
    const returned = parseNetcoPost(withWaybill({ StatusName: 'Chuyển hoàn' }), NUMBER);
    expect(returned).toMatchObject({ current_stage: 'returned', last_status_text: 'Chuyển hoàn' });
    const headline = parseNetcoPost(withData({ DataDetail: [] }), NUMBER);
    expect(headline).toMatchObject({ current_stage: 'delivered', last_status_text: 'Giao hàng thành công', events: [] });
  });

  it('reads an empty result as not found, a failed one as inconclusive and a waybill without scans or status as no history', () => {
    expect(() => parseNetcoPost(actionResult(missing), PUBLIC)).toThrow(expect.objectContaining({ kind: 'not_found' }));
    expect(() => parseNetcoPost({ success: true, data: null }, NUMBER)).toThrow(expect.objectContaining({ kind: 'not_found' }));
    expect(() => parseNetcoPost({ success: false, data: {} }, NUMBER)).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    expect(() => parseNetcoPost(withData({ Data: [] }), NUMBER)).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    expect(() => parseNetcoPost(withData({ Data: [{ Code: NUMBER }], DataDetail: [] }), NUMBER)).toThrow(expect.objectContaining({ name: 'NoHistoryError' }));
  });

  it('refuses another waybill and replies it cannot read', () => {
    for (const payload of [withWaybill({ Code: 'CRG000000002' }), withData({ Data: {} }), withData({ DataDetail: {} }),
      withData({ DataDetail: ['x'] }), withData({ DataDetail: [{ Note: 'Nhập kho', DateTime: '04/03/2026 06:30' }] }),
      withData({ DataDetail: [{ Note: 'Nhập kho', DateTime: '2026-02-30T06:30:00' }] }), withWaybill({ StatusName: {} }), 'x']) {
      expect(() => parseNetcoPost(payload, NUMBER), JSON.stringify(payload).slice(0, 80)).toThrow(expect.objectContaining({ kind: 'schema' }));
    }
    expect(() => actionResult(new TextEncoder().encode('0:{"a":"$@1"}\n1:E{"digest":"NEXT_REDIRECT;replace;/vi;307;"}\n'))).toThrow(expect.objectContaining({ kind: 'schema' }));
    expect(() => actionResult(new TextEncoder().encode('0:{"a":"$@1"}\n1:E{"digest":"123"}\n'))).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    expect(actionResult(new TextEncoder().encode('0:{"a":"$@1"}\n2:T6,Nhập\n1:{"success":true,"data":{"Note":"$2","x":"$$1"}}\n')))
      .toEqual({ success: true, data: { Note: 'Nhập', x: '$1' } });
  });

  it('names the action bound to the waybill lookup in the page’s own chunks, the last one first', async () => {
    expect(pageChunks(PAGE, NETCO_PAGE)).toEqual(['https://netco.com.vn/_next/static/chunks/aa11.js', 'https://netco.com.vn/_next/static/chunks/bb22.js']);
    expect(lookupActionId(CHUNK)).toBe(NEW_ACTION);
    expect(lookupActionId(CHUNK.replace('"trackLading"', '"trackOther"'))).toBeUndefined();
    const read = vi.fn(async (url: string) => (url.endsWith('aa11.js') ? CHUNK : 'nothing'));
    await expect(discoverActionId(PAGE, NETCO_PAGE, read)).resolves.toBe(NEW_ACTION);
    expect(read.mock.calls.map(([url]) => url.split('/').pop())).toEqual(['bb22.js', 'aa11.js']);
  });

  it('posts the waybill to the page’s action, as the page does', async () => {
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async () => component(missing));
    const tracker = adapter(environment(fetcher));
    await expect(tracker.track({ number: PUBLIC.toLowerCase() })).rejects.toMatchObject({ kind: 'not_found' });
    await expect(tracker.recognize!(PUBLIC)).resolves.toEqual({ known: false });
    const [url, init] = fetcher.mock.calls[0]!;
    expect(String(url)).toBe(NETCO_PAGE);
    expect(init).toMatchObject({ method: 'POST', body: `[{"Code":"${PUBLIC}","FinishMonth":3}]` });
    expect(new Headers(init!.headers).get('next-action')).toBe(NETCO_ACTION);
    await expect(tracker.track({ number: 'CRG 1' })).rejects.toMatchObject({ kind: 'invalid_input' });
    const known = vi.fn<typeof fetch>().mockResolvedValue(component(found));
    await expect(adapter(environment(known)).recognize!(NUMBER)).resolves.toMatchObject({ known: true });
  });

  it('reads the current action from the page when the tracker no longer knows its id, and keeps it', async () => {
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async (input, init) => {
      const url = String(input);
      if (init?.method === 'POST') {
        const action = new Headers(init.headers).get('next-action');
        return action === NEW_ACTION ? component(found) : new Response('Server action not found.', { status: 404, headers: { 'x-nextjs-action-not-found': '1' } });
      }
      if (url === NETCO_PAGE) return new Response(PAGE, { status: 200 });
      return new Response(url.endsWith('aa11.js') ? CHUNK : '', { status: 200 });
    });
    const tracker = new NetcoPostTracker({ fetcher, recorder: NOOP_RECORDER });
    await expect(tracker.fetch(NUMBER)).resolves.toMatchObject({ current_stage: 'delivered' });
    await expect(tracker.fetch(NUMBER)).resolves.toMatchObject({ current_stage: 'delivered' });
    const posts = fetcher.mock.calls.filter(([, init]) => init?.method === 'POST').map(([, init]) => new Headers(init!.headers).get('next-action'));
    expect(posts).toEqual([NETCO_ACTION, NEW_ACTION, NEW_ACTION]);
  });

  it('treats a page that names no new action as a changed lookup, a check as a challenge and other answers as an unavailable tracker', async () => {
    const unknown = new Response('Server action not found.', { status: 404, headers: { 'x-nextjs-action-not-found': '1' } });
    const sameId = vi.fn<typeof fetch>().mockImplementation(async (_input, init) => (init?.method === 'POST' ? unknown.clone()
      : new Response(PAGE, { status: 200 })));
    await expect(new NetcoPostTracker({ fetcher: sameId }).fetch(NUMBER)).rejects.toMatchObject({ kind: 'schema' });
    const checked = vi.fn<typeof fetch>().mockResolvedValue(new Response('<title>Just a moment...</title>', { status: 403 }));
    await expect(adapter(environment(checked)).track({ number: NUMBER })).rejects.toMatchObject({ kind: 'challenge' });
    const throttled = vi.fn<typeof fetch>().mockResolvedValue(new Response('', { status: 429 }));
    await expect(adapter(environment(throttled)).track({ number: NUMBER })).rejects.toMatchObject({ kind: 'rate_limited' });
    const moved = vi.fn<typeof fetch>().mockResolvedValue(new Response('', { status: 404 }));
    await expect(adapter(environment(moved)).track({ number: NUMBER })).rejects.toMatchObject({ kind: 'transport' });
  });
});
