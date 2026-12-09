import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { NoHistoryError } from '../../core/errors/index.js';
import { normalizeCarrierResult } from '../../core/result/index.js';
import { delayedFetcher } from '../../core/testing/hang.js';
import { fakeBudgetClock } from '../../testing/budgetClock.js';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { detectCarrierMatch } from '../../core/detection/index.js';
import { createTracker } from '../../facade/index.js';
import { adapter, YtoTracker } from './adapter.js';
import { normalizeYtoNumber, parseYto } from './parser.js';

const NUMBER = 'YT0000000000001';
const fixture = () => JSON.parse(readFileSync(new URL('./fixtures/delivered.json', import.meta.url), 'utf8'));

describe('YTO domestic parser', () => {
  it('returns identity-bound scans in China time and excludes expanded private details', () => {
    const result = normalizeCarrierResult(parseYto(fixture(), NUMBER));
    expect(result).toMatchObject({ status: 'delivered', current_stage: 'delivered', timezone: 'Asia/Shanghai',
      last_update: '2026-01-03T18:00:00+08:00', delivered_at: '2026-01-03T18:00:00+08:00' });
    expect(result.events).toHaveLength(6);
    expect(result.events?.map(event => event.stage)).toEqual(['delivered', 'ready_for_pickup', 'out_for_delivery', 'in_transit', 'in_transit', 'accepted']);
    expect(result.events?.[0]).toMatchObject({ description: 'Delivered', provider_code: '745', location: 'Example destination depot' });
    expect(JSON.stringify(result)).not.toMatch(/13000000000|Private synthetic|Example recipient|Synthetic address|signPic|weight/);
  });

  it.each(['wrong', 'echo-only', 'duplicate', 'mixed-row'])('rejects %s identity evidence', mode => {
    const value = fixture();
    if (mode === 'wrong') value[0].waybillNo = 'YT9999999999999';
    if (mode === 'echo-only') { value[0].requested = NUMBER; delete value[0].waybillNo; }
    if (mode === 'duplicate') value.push(value[0]);
    if (mode === 'mixed-row') value[0].waybillProcessInfo[0].waybillNo = 'YT9999999999999';
    expect(() => parseYto(value, NUMBER)).toThrow(expect.objectContaining({ kind: 'schema' }));
  });

  it("marks the two newest scans a visitor gets as part of a longer history, and no other answer", () => {
    const first = (count: number) => {
      const value = fixture();
      value[0].waybillProcessInfo = value[0].waybillProcessInfo.slice(0, count);
      return parseYto(value, NUMBER);
    };
    expect(first(2)).toMatchObject({ history_truncated: true, events: [{ stage: 'delivered' }, { stage: 'ready_for_pickup' }] });
    for (const count of [1, 3, 6]) expect(first(count)).not.toHaveProperty('history_truncated');
  });

  it('keeps empty or archived replies indeterminate rather than inventing absence', () => {
    for (const value of [[], [{ waybillNo: NUMBER }], [{ waybillNo: NUMBER, waybillProcessInfo: [] }]]) {
      expect(() => parseYto(value, NUMBER)).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    }
    // The number echoed without scans, as for a waybill not scanned yet, is no history.
    for (const value of [[{ waybillNo: NUMBER, personalOrder: false, signPic: false }], [{ waybillNo: NUMBER, waybillProcessInfo: [] }]]) {
      expect(() => parseYto(value, NUMBER)).toThrow(NoHistoryError);
    }
    expect(() => parseYto([], NUMBER)).not.toThrow(NoHistoryError);
    for (const value of [null, {}, [{ waybillNo: NUMBER, waybillProcessInfo: {} }]]) {
      expect(() => parseYto(value, NUMBER)).toThrow(expect.objectContaining({ kind: 'schema' }));
    }
  });

  it('retains return dispatch through subsequent movement, pickup and signature scans', () => {
    const value = fixture();
    value[0].waybillProcessInfo.splice(4, 0, { ...value[0].waybillProcessInfo[4],
      opCode: '835', opName: '退回件扫描', opTime: '2026-01-02 19:00:00', ioTypeName: '退回一次' });
    const result = parseYto(value, NUMBER);
    expect(result).toMatchObject({ status: 'exception', current_stage: 'returned' });
    expect(result.delivered_at).toBeUndefined();
    expect(result.events?.slice(0, 5).map(event => event.stage)).toEqual(['returned', 'ready_for_pickup', 'out_for_delivery', 'in_transit', 'exception']);
    expect(result.events?.slice(0, 5).every(event => event.provider_leg === 'return')).toBe(true);
    expect(result.events?.slice(5).every(event => event.provider_leg === undefined)).toBe(true);
  });

  it('keeps return transit open until confirmed sender delivery', () => {
    const value = fixture();
    value[0].waybillProcessInfo.splice(4, 0, { ...value[0].waybillProcessInfo[4],
      opCode: '835', opName: '退回件扫描', opTime: '2026-01-02 19:00:00' });
    value[0].waybillProcessInfo.shift();
    expect(parseYto(value, NUMBER)).toMatchObject({ status: 'in_transit', current_stage: 'ready_for_pickup' });
    value[0].waybillProcessInfo.shift();
    expect(parseYto(value, NUMBER)).toMatchObject({ status: 'out_for_delivery', current_stage: 'out_for_delivery' });
    value[0].waybillProcessInfo.shift();
    expect(parseYto(value, NUMBER)).toMatchObject({ status: 'in_transit', current_stage: 'in_transit' });
    value[0].waybillProcessInfo.shift();
    expect(parseYto(value, NUMBER)).toMatchObject({ status: 'exception', current_stage: 'exception', last_status_text: 'Return to the sender started' });
  });

  it.each(['return-type', 'signature'])('recognizes explicit %s return evidence without exposing its description', mode => {
    const value = fixture();
    if (mode === 'return-type') value[0].waybillProcessInfo[0].ioTypeName = '退回一次';
    else value[0].waybillProcessInfo[0].description = '您的快件已投递，收件人: 退回。Private synthetic courier 13000000000';
    const result = parseYto(value, NUMBER);
    expect(result).toMatchObject({ status: 'exception', current_stage: 'returned' });
    expect(result.events?.[0]).toMatchObject({ stage: 'returned', provider_leg: 'return' });
    expect(result.delivered_at).toBeUndefined();
    expect(JSON.stringify(result)).not.toMatch(/13000000000|Private synthetic/);
  });

  it('does not treat arrival at a collection point or station dispatch as recipient delivery', () => {
    const value = fixture(); value[0].waybillProcessInfo.shift();
    expect(parseYto(value, NUMBER)).toMatchObject({ status: 'in_transit', current_stage: 'ready_for_pickup' });
    value[0].waybillProcessInfo[0].extTrack.signType = '1';
    expect(parseYto(value, NUMBER)).toMatchObject({ status: 'in_transit', current_stage: 'in_transit' });
    expect(parseYto(value, NUMBER).delivered_at).toBeUndefined();
  });

  it('keeps a security check in the network moving', () => {
    const value = fixture();
    value[0].waybillProcessInfo.splice(3, 0, { ...value[0].waybillProcessInfo[3],
      opCode: '996', opName: '冬运会安检', opTime: '2026-01-02 21:00:00', description: '快件已安检' });
    value[0].waybillProcessInfo.splice(0, 3);
    const result = parseYto(value, NUMBER);
    expect(result).toMatchObject({ status: 'in_transit', current_stage: 'in_transit', last_status_text: 'Security check' });
    expect(result.events?.[0]).toMatchObject({ provider_code: '996', stage: 'in_transit' });
  });

  it("reads the courier's own pickup as the pickup scan", () => {
    const value = fixture();
    const pickup = value[0].waybillProcessInfo.at(-1);
    value[0].waybillProcessInfo = [{ ...pickup, opCode: '310', opName: '业务员收件', opTime: '2026-01-01 08:00:00' }];
    const result = parseYto(value, NUMBER);
    expect(result).toMatchObject({ status: 'in_transit', current_stage: 'accepted', last_status_text: 'Picked up' });
    expect(result.events?.[0]).toMatchObject({ provider_code: '310', stage: 'accepted', description: 'Picked up' });
  });

  it('leaves unknown operations unmapped even when earlier history was delivered', () => {
    const value = fixture();
    value[0].waybillProcessInfo.unshift({ ...value[0].waybillProcessInfo[0], opCode: 'NEW', opName: 'New operation', opTime: '2026-01-04 10:00:00' });
    const result = parseYto(value, NUMBER);
    expect(result).toMatchObject({ status: 'unknown', last_status_text: 'New operation' });
    expect(result.current_stage).toBeUndefined(); expect(result.events?.[0]!.stage).toBeUndefined();
    expect(result.delivered_at).toBeUndefined();
  });

  it.each(['2026-02-30 18:00:00', '2026-01-03', '2026-01-03 25:00:00', 'unknown', ''])('keeps clock uncertainty %s without borrowing an older scan instant', clock => {
    const value = fixture(); value[0].waybillProcessInfo[0].opTime = clock;
    const result = parseYto(value, NUMBER);
    expect(result.last_update).toBeNull(); expect(result.delivered_at).toBeUndefined();
    expect(result.events?.[0]!.time).toBeUndefined();
    expect(result.events?.[0]!.provider_time_text).toBe(clock || undefined);
    expect(result.events?.[1]!.time).toBe('2026-01-03T12:00:00+08:00');
  });

  it('reads a scan sent without its label or place by its code and the place its description names', () => {
    const value = fixture();
    const scans = value[0].waybillProcessInfo.filter((scan: { opCode: string }) => ['131', '171'].includes(scan.opCode));
    value[0].waybillProcessInfo = scans.map((row: Record<string, unknown>) => {
      const scan = { ...row }; delete scan.opName; delete scan.opOrgName;
      return { ...scan, description: scan.opCode === '171' ? '您的快件已经到达【Example arrival depot】【物流问题请致电（专属热线:95000）更快解决】'
        : '您的快件离开【Example departure hub】，已发往【Example arrival depot】' };
    });
    const result = parseYto(value, NUMBER);
    expect(result.events?.map(({ provider_code, stage, description, location }) => ({ provider_code, stage, description, location }))).toEqual([
      { provider_code: '171', stage: 'in_transit', description: 'Unloaded at a sorting centre', location: 'Example arrival depot' },
      { provider_code: '131', stage: 'in_transit', description: 'Loaded for transport', location: 'Example departure hub' },
    ]);
    expect(JSON.stringify(result)).not.toMatch(/95000|热线/);
    // The city a parcel passes through between centres is the place of its city information.
    const passing = structuredClone(value);
    passing[0].waybillProcessInfo = [{ waybillNo: NUMBER, opTime: '2026-01-04 12:59:34', opCode: '123', description: '快件途径示例市' },
      { waybillNo: NUMBER, opTime: '2026-01-04 06:50:03', opCode: '123', description: '快件途经示例自治州' }];
    expect(parseYto(passing, NUMBER).events?.map(({ provider_code, stage, description, location }) => ({ provider_code, stage, description, location }))).toEqual([
      { provider_code: '123', stage: 'in_transit', description: 'In transit', location: '示例市' },
      { provider_code: '123', stage: 'in_transit', description: 'In transit', location: '示例自治州' },
    ]);
    for (const description of ['快件途径示例市，请联系派件员13000000000', '快件途径', '快件城市信息']) {
      passing[0].waybillProcessInfo[0].description = description;
      expect(parseYto(passing, NUMBER).events?.[0]!.location, description).toBeUndefined();
    }
    // A contact in the first bracket is no place, and a code without a label of its own stays malformed.
    value[0].waybillProcessInfo[0].description = '您的快件已经到达【派件员 Example 13000000000】';
    expect(parseYto(value, NUMBER).events?.[0]!.location).toBeUndefined();
    value[0].waybillProcessInfo[0].opCode = '999';
    expect(() => parseYto(value, NUMBER)).toThrow(expect.objectContaining({ kind: 'schema' }));
    // A code the website's client or a provider labels takes that label.
    value[0].waybillProcessInfo[0].opCode = '756';
    value[0].waybillProcessInfo[0].description = '您好，圆通速递快递员正在处理中，如有问题请联系物流客服。【Example depot】';
    expect(parseYto(value, NUMBER).events?.[0]).toMatchObject({ provider_code: '756', stage: 'in_transit' });
    // The locker or station code takes its label from its sign type: stored for collection, or taken back out.
    value[0].waybillProcessInfo[0].opCode = '751';
    value[0].waybillProcessInfo[0].description = '您的快件已存放至【Example驿站】，请您及时取件';
    expect(parseYto(value, NUMBER).events?.[0]).toMatchObject({ provider_code: '751', stage: 'ready_for_pickup', description: 'In a parcel locker or pickup station' });
    value[0].waybillProcessInfo[0].extTrack = { signType: '1' };
    expect(parseYto(value, NUMBER).events?.[0]).toMatchObject({ stage: 'in_transit', description: 'Taken out of the locker by the courier' });
  });

  it("reads a YTO Global waybill's overseas centre scans in China time, with the centre their description names", async () => {
    const number = 'YTG990000000017';
    const reply = [{ waybillNo: number, waybillProcessInfo: [
      { waybillNo: number, opTime: '2026-01-02 16:46:08', opCode: 'SENT_SCAN', description: 'Example centre,派送扫描' },
      { waybillNo: number, opTime: '2026-01-02 12:10:44', opCode: 'DEBUS', description: 'Example centre,已收入' },
      { waybillNo: number, opTime: '2026-01-02 12:09:35', opCode: 'PU_PICKUP_SUCCESS', description: 'Example centre,已揽收' },
    ] }];
    expect(parseYto(reply, number)).toMatchObject({ status: 'out_for_delivery', current_stage: 'out_for_delivery', last_status_text: 'Out for delivery',
      last_update: '2026-01-02T16:46:08+08:00', events: [
        { provider_code: 'SENT_SCAN', stage: 'out_for_delivery', description: 'Out for delivery', time: '2026-01-02T16:46:08+08:00', location: 'Example centre' },
        { provider_code: 'DEBUS', stage: 'in_transit', description: 'Received at a sorting centre', time: '2026-01-02T12:10:44+08:00', location: 'Example centre' },
        { provider_code: 'PU_PICKUP_SUCCESS', stage: 'accepted', description: 'Picked up', time: '2026-01-02T12:09:35+08:00', location: 'Example centre' },
      ] });
    expect(parseYto(reply, number).events?.[0]!.local_time).toBeUndefined();
    expect(detectCarrierMatch(number)).toMatchObject({ carrier: 'yto', confidence: 'high' });
    expect(detectCarrierMatch('YTG99000000001').carrier).not.toBe('yto');
    // A centre's code of its own, without a label, takes the label its description gives after
    // the centre, keeps no stage, and does not stop the lookup.
    reply[0]!.waybillProcessInfo.unshift({ waybillNo: number, opTime: '2026-01-02 17:18:58', opCode: 'NEW_WORDED_CODE', description: 'Example depot,派送中' });
    const later = parseYto(reply, number);
    expect(later).toMatchObject({ status: 'unknown', last_status_text: '派送中', last_update: '2026-01-02T17:18:58+08:00' });
    expect(later.events?.[0]).toEqual({ provider_code: 'NEW_WORDED_CODE', description: '派送中', time: '2026-01-02T17:18:58+08:00', location: 'Example depot' });
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async () => new Response(JSON.stringify(reply), { headers: { 'content-type': 'application/json' } }));
    const tracked = await createTracker({ fetcher, env: {}, providers: [] }).track({ carrier: 'yto', number });
    expect(tracked.result.events?.map(event => event.provider_code)).toEqual(['NEW_WORDED_CODE', 'SENT_SCAN', 'DEBUS', 'PU_PICKUP_SUCCESS']);
    // Without the centre, the description's clauses before a contact are the label.
    reply[0]!.waybillProcessInfo[0]!.description = '派送中，派件员 13000000000';
    expect(parseYto(reply, number).events?.[0]).toMatchObject({ description: '派送中' });
    expect(parseYto(reply, number).events?.[0]!.location).toBeUndefined();
    // A description that opens with a contact gives no label, and a code of digits needs its own.
    reply[0]!.waybillProcessInfo[0]!.description = '派件员 13000000000';
    expect(() => parseYto(reply, number)).toThrow(expect.objectContaining({ kind: 'schema' }));
    reply[0]!.waybillProcessInfo[0] = { waybillNo: number, opTime: '2026-01-02 17:18:58', opCode: '999', description: 'Example depot,派送中' };
    expect(() => parseYto(reply, number)).toThrow(expect.objectContaining({ kind: 'schema' }));
    reply[0]!.waybillProcessInfo.shift();
    // A centre's name that carries a contact is no place.
    reply[0]!.waybillProcessInfo[1]!.description = '派件员 13000000000,已收入';
    expect(parseYto(reply, number).events?.[1]!.location).toBeUndefined();
  });

  it.each([null, {}, { waybillNo: NUMBER, opCode: 'NEW' }, { waybillNo: NUMBER, opName: '下车扫描' }])('rejects malformed scans %s without dropping them', scan => {
    const value = fixture(); value[0].waybillProcessInfo.unshift(scan);
    expect(() => parseYto(value, NUMBER)).toThrow(expect.objectContaining({ kind: 'schema' }));
  });

  it('deduplicates exact rows and bounds output while preserving the newest evidence', () => {
    const value = fixture(); value[0].waybillProcessInfo.push(value[0].waybillProcessInfo[0]);
    const deduplicated = parseYto(value, NUMBER);
    expect(deduplicated.events).toHaveLength(6);
    expect(deduplicated.current_stage).toBe('delivered');
    expect(deduplicated.events?.[0]!.provider_code).toBe('745');
    expect(deduplicated.events?.[0]!.time).toBe('2026-01-03T18:00:00+08:00');
    for (let i = 0; i < 110; i++) value[0].waybillProcessInfo.unshift({ ...value[0].waybillProcessInfo[0], opOrgName: `Example depot ${i}` });
    expect(parseYto(value, NUMBER).events).toHaveLength(100);
    expect(parseYto(value, NUMBER).events?.[0]!.location).toBe('Example depot 109');
    value[0].waybillProcessInfo = Array.from({ length: 1001 }, () => value[0].waybillProcessInfo[0]);
    expect(() => parseYto(value, NUMBER)).toThrow(expect.objectContaining({ kind: 'schema' }));
  });

  it('backs the declared capabilities with synthetic history', () => {
    const capabilities = JSON.parse(readFileSync(new URL('./carrier.json', import.meta.url), 'utf8')).capabilities as string[];
    const result = parseYto(fixture(), NUMBER);
    const supported: Record<string, boolean> = { history: Boolean(result.events?.length), location: Boolean(result.events?.some(event => event.location)) };
    for (const capability of capabilities) expect(supported[capability], capability).toBe(true);
  });
});

describe('YTO domestic retrieval', () => {
  it('uses the actual anonymous JSON-array request without session bootstrap', async () => {
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async () => new Response(JSON.stringify(fixture())));
    const instance = adapter({ fetcher, recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });
    expect(instance.id).toBe('yto'); expect(instance.steps).toEqual(['direct', 'retry']);
    expect(normalizeYtoNumber('yt-0000000000001')).toBe(NUMBER);
    await instance.track({ number: NUMBER }); await instance.track({ number: NUMBER });
    expect(fetcher).toHaveBeenCalledTimes(2);
    for (const [url, init] of fetcher.mock.calls) {
      expect(url).toBe('https://www.ytoexpress.com/ec/order/gwWaybillInfoList');
      expect(init).toMatchObject({ method: 'POST', cache: 'no-store', redirect: 'error', body: JSON.stringify([NUMBER]) });
      const headers = new Headers(init?.headers);
      expect(headers.get('Content-Type')).toBe('application/json'); expect(headers.get('source')).toBe('PC');
      expect(headers.has('Cookie')).toBe(false); expect(headers.has('jwt-token')).toBe(false);
      expect(init?.signal).toBeInstanceOf(AbortSignal);
    }
  });

  it.each(['123', 'YT0000000000001,OTHER', 'YT0000000000001&query=OTHER'])('rejects invalid input %s before I/O', async number => {
    const fetcher = vi.fn<typeof fetch>();
    await expect(new YtoTracker({ fetcher }).fetch(number)).rejects.toMatchObject({ kind: 'invalid_input' });
    expect(fetcher).not.toHaveBeenCalled();
  });

  it.each([[401, 'challenge'], [403, 'challenge'], [404, 'transport'], [410, 'transport'], [429, 'rate_limited'], [503, 'maintenance']])('keeps endpoint HTTP %s separate from parcel absence', async (status, kind) => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(new Response('Failure', { status: Number(status) }));
    await expect(new YtoTracker({ fetcher }).fetch(NUMBER)).rejects.toMatchObject({ kind });
    // An HTTP status is never sent again.
    expect(fetcher).toHaveBeenCalledTimes(1);
  });

  it('tries once more after a read that does not reach the site', async () => {
    const fetcher = vi.fn<typeof fetch>().mockRejectedValueOnce(new TypeError('fetch failed'))
      .mockResolvedValueOnce(new Response(JSON.stringify(fixture())));
    const recorder = { ...NOOP_RECORDER, step: vi.fn() };
    await expect(new YtoTracker({ fetcher, recorder }).fetch(NUMBER, { budgetMs: 2000 })).resolves.toMatchObject({ current_stage: 'delivered' });
    // YTO's own addresses first, then the website's CDN name.
    expect(fetcher.mock.calls.map(([url]) => url)).toEqual(['https://www.ytoexpress.com/ec/order/gwWaybillInfoList',
      'https://www.yto.net.cn/ec/order/gwWaybillInfoList']);
    expect(fetcher.mock.calls[1]![1]).toMatchObject({ method: 'POST', body: JSON.stringify([NUMBER]) });
    expect(recorder.step).toHaveBeenCalledWith(expect.objectContaining({ step: 'retry', outcome: 'ok' }));
  });

  it('gives a hanging first read half of the budget and the retry the rest', async () => {
    fakeBudgetClock();
    const { fetcher, ended } = delayedFetcher([{ afterMs: Infinity }, { afterMs: Infinity }]);
    const lookup = expect(new YtoTracker({ fetcher }).fetch(NUMBER, { budgetMs: 2000 })).rejects.toThrow();
    await vi.advanceTimersByTimeAsync(2000);
    await lookup;
    expect(fetcher).toHaveBeenCalledTimes(2);
    expect(ended).toEqual([1000, 2000]);
  });

  it('recognizes a waybill with scans, gives no verdict on an echo without scans and asks nothing for a number YTO does not issue', async () => {
    // Synthetic: a G waybill, the form low detection leaves to recognition.
    const waybill = 'G00000000001';
    const scanned = fixture();
    scanned[0].waybillNo = waybill;
    for (const row of scanned[0].waybillProcessInfo) row.waybillNo = waybill;
    const reply = (value: unknown) => vi.fn<typeof fetch>().mockImplementation(async () => new Response(JSON.stringify(value)));
    const recognizer = (fetcher: typeof fetch) => adapter({ fetcher, recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });
    await expect(recognizer(reply(scanned)).recognize!(waybill)).resolves.toMatchObject({ known: true, lastActivityAt: '2026-01-03T10:00:00.000Z' });
    // The feed answers a waybill not scanned yet the same way as one YTO never issued.
    await expect(recognizer(reply([{ waybillNo: waybill }])).recognize!(waybill)).rejects.toThrow(NoHistoryError);
    const unused = vi.fn<typeof fetch>();
    await expect(recognizer(unused).recognize!('ABC123')).resolves.toEqual({ known: false });
    expect(unused).not.toHaveBeenCalled();
  });

  it('propagates cancellation, fractional deadlines and streaming limits', async () => {
    const unused = vi.fn<typeof fetch>();
    await expect(new YtoTracker({ fetcher: unused }).fetch(NUMBER, { signal: AbortSignal.abort() })).rejects.toThrow();
    expect(unused).not.toHaveBeenCalled();
    const slow = vi.fn<typeof fetch>().mockImplementation(async (_url, init) => {
      await new Promise<void>(resolve => init?.signal?.addEventListener('abort', () => resolve(), { once: true }));
      init?.signal?.throwIfAborted(); return new Response(JSON.stringify(fixture()));
    });
    await expect(new YtoTracker({ fetcher: slow }).fetch(NUMBER, { budgetMs: 20.5 })).rejects.toThrow();
    const oversized = vi.fn<typeof fetch>().mockResolvedValue(new Response('x'.repeat(1_000_001)));
    await expect(new YtoTracker({ fetcher: oversized }).fetch(NUMBER)).rejects.toThrow('unexpectedly large');
  });
});
