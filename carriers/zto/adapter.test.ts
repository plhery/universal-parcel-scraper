import { describe, expect, it, vi } from 'vitest';
import { detectCarrierMatch } from '../../core/detection/index.js';
import { finishAdapterAnswer } from '../../core/adapter/run.js';
import { recognitionCandidates } from '../../core/catalog/recognition.js';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { TrawlClient } from '../../core/transport/trawl.js';
import { adapter } from './adapter.js';
import { API, normalizeZtoNumber, parseZto } from './parser.js';
import { statusMap } from './status.js';
import { sameInstantIdentityPolicy } from '../../app.js';
import { statusMapAnswer } from '../../core/catalog/statusMaps.js';
import { viewerText } from '../../testing/viewerText.js';

const number = '79990000000001', other = '79990000000002';
const found = () => ({ status: true, statusCode: 'E0000', result: { items: [{ billCode: number, recipientName: 'PRIVATE', traces: [
  { traceTime: Date.UTC(2031, 3, 18, 8), traceTypeCode: 'DISPATCHING', traceTypeDesc: '派件', traceSiteName: 'Example depot', traceDescText: 'PRIVATE' },
  { traceTime: Date.UTC(2031, 3, 18, 12), traceTypeCode: 'SIGNED', traceTypeDesc: '签收', traceSiteName: 'Example depot', traceDescText: 'PRIVATE' },
] }] } });
const challenge = { status: false, statusCode: '10201', message: '请输入验证码', result: null };
const reply = (value: unknown) => new Response(JSON.stringify(value), { headers: { 'Content-Type': 'application/json' } });
const capture = (value: unknown, status = 200, submitted = number) => ({ url: API, trackingNumberSubmitted: submitted,
  status, headers: {}, body: JSON.stringify(value), truncated: false, base64Encoded: false, error: null });
const environment = () => ({ env: {}, trawl: null, browserExecutablePath: null, recorder: NOOP_RECORDER,
  fetcher: vi.fn<typeof fetch>(async () => reply(challenge)) });

describe('ZTO', () => {
  it('shares domestic candidate validation and requires the complete identity', () => {
    expect(detectCarrierMatch(number).candidates).toContain('zto');
    expect(detectCarrierMatch(number).carrier).not.toBe('zto');
    expect(recognitionCandidates(number, { hint: 'zto' }).map(row => row.carrier)).not.toContain('zto');
    expect(normalizeZtoNumber('7999 0000000001')).toBe(number);
    expect(normalizeZtoNumber('999000000001')).toBe('999000000001');
    for (const input of [number + '0', '89990000000001', 'ABC79990000000001']) expect(() => normalizeZtoNumber(input)).toThrow(expect.objectContaining({ kind: 'invalid_input' }));
    const wrong = found(); wrong.result.items[0]!.billCode = other;
    expect(() => parseZto(wrong, number)).toThrow(expect.objectContaining({ kind: 'schema' }));
  });

  it('is asked through the browser about its fourteen-digit 73 and 79 series alone', () => {
    for (const series of ['73990000000001', number]) {
      expect(detectCarrierMatch(series), series).toMatchObject({ carrier: 'unknown', confidence: 'low' });
      expect(recognitionCandidates(series, { phase: 'browser' }).map(row => row.carrier), series).toEqual(['zto']);
      expect(recognitionCandidates(series).map(row => row.carrier), series).not.toContain('zto');
    }
    for (const input of ['74990000000001', '78990000000001', '739900000000011', '799900000000011', '739800000006']) {
      expect(recognitionCandidates(input, { phase: 'browser' }).map(row => row.carrier)).not.toContain('zto');
    }
  });
  it("keeps ZTO's sentence beside its label, who signed, where the parcel waited and the recipient", () => {
    const told = found(); told.result.items[0]!.recipientName = 'Jane Example';
    told.result.items[0]!.traces[0]!.traceTypeCode = 'ARRIVED'; told.result.items[0]!.traces[0]!.traceTypeDesc = '已代收';
    told.result.items[0]!.traces[0]!.traceDescText = '快件已送达【示例驿站，电话：13800000000】，取件地址：示例路一号，请及时取件';
    told.result.items[0]!.traces[1]!.traceDescText = '您的快件已送达，如遇问题请联系快递员【示例：13800000000】。签收人：公司前台 ，网点电话：0755-12345678';
    const result = parseZto(told, number);
    expect(result).toMatchObject({ current_stage: 'delivered', signed_by: '公司前台', pickup_point: '示例驿站\n示例路一号', receiver_name: 'Jane Example', courier_name: '示例', courier_phone: '13800000000' });
    expect(viewerText(result)).not.toMatch(/公司前台|Jane Example|示例：|courier_(?:name|phone)":"/);
    expect(result.events).toMatchObject([
      { description: 'Signed for', original_description: '您的快件已送达，如遇问题请联系快递员【示例：13800000000】。签收人：公司前台 ，网点电话：0755-12345678' },
      { description: 'Held at a collection point for the recipient', original_description: '快件已送达【示例驿站，电话：13800000000】，取件地址：示例路一号，请及时取件' },
    ]);
  });
  it('tells neither the station a parcel has left nor who signed before it moved on', () => {
    const scans = (...rows: [code: string, label: string, sentence: string][]) => {
      const told = found();
      told.result.items[0]!.traces = rows.map(([traceTypeCode, traceTypeDesc, traceDescText], hour) => ({
        traceTime: Date.UTC(2031, 3, 17, hour), traceTypeCode, traceTypeDesc, traceSiteName: 'Example hub', traceDescText })).reverse();
      return parseZto(told, number);
    };
    const waits: [string, string, string] = ['ARRIVED', '已代收', '快件已送达【示例驿站，电话：13800000000】，取件地址：示例路一号，请及时取件'];
    const signed: [string, string, string] = ['SIGNED', '已签收', '您的快件已送达。签收人：示例收件人'];
    const round: [string, string, string] = ['DISPATCHING', '派件中', '示例网点正在为您派件'];
    const unsigned: [string, string, string] = ['SIGNED', '已签收', '您的快件已送达'];
    expect(scans(waits, unsigned)).toMatchObject({ current_stage: 'delivered', pickup_point: '示例驿站\n示例路一号' });
    expect(scans(waits, round, unsigned)).not.toHaveProperty('pickup_point');
    expect(scans(waits, round, ['ARRIVED', '已代收', '快件已暂放'])).not.toHaveProperty('pickup_point');
    const later = scans(signed, ['TRANSITING', '运输中', '快件离开示例网点'], round, unsigned);
    expect(later).toMatchObject({ current_stage: 'delivered' });
    expect(later).not.toHaveProperty('signed_by');
  });
  it('reads the scans after a return as the way back, whose signature at the first branch is the sender\'s', () => {
    const scans = (...rows: [code: string, label: string, place: string, sentence?: string][]) => {
      const told = found();
      told.result.items[0]!.traces = rows.map(([traceTypeCode, traceTypeDesc, traceSiteName, traceDescText = 'PRIVATE'], hour) => ({
        traceTime: Date.UTC(2031, 3, 17, hour), traceTypeCode, traceTypeDesc, traceSiteName, traceDescText })).reverse();
      return parseZto(told, number);
    };
    const out: [string, string, string][] = [['RECEIVED', '已揽收', 'First branch'], ['TRANSITING', '运输中', 'Example hub'], ['RETURNED', '已退回', 'Example hub']];
    const stages = (result: ReturnType<typeof scans>) => result.events!.map((event) => [event.stage, event.return_state]);
    const under = ['exception', 'under_way'];
    const back = scans(...out, ['TRANSITING', '运输中', 'Example hub'], ['TRANSITING', '运输中', 'First hub']);
    expect(back).toMatchObject({ status: 'exception', current_stage: 'exception', current_stage_source: 'carrier_map' });
    expect(stages(back).slice(0, 3)).toEqual([under, under, ['exception', undefined]]);
    const home = scans(...out, ['TRANSITING', '运输中', 'First hub'], ['DISPATCHING', '派件中', 'First branch'], ['SIGNED', '已签收', 'First branch', '您的快件已送达。签收人：示例寄件人']);
    expect(home).toMatchObject({ current_stage: 'returned' });
    expect(home).not.toHaveProperty('signed_by');
    expect(stages(home).slice(0, 3)).toEqual([['returned', undefined], under, under]);
    // Another branch's round and signature are the recipient's, at once or after a hub.
    for (const way of [[], [['TRANSITING', '运输中', 'First hub']]] as [string, string, string][][]) {
      const again = scans(...out, ...way, ['DISPATCHING', '派件中', 'Last branch'], ['SIGNED', '已签收', 'Last branch']);
      expect(again).toMatchObject({ status: 'delivered', current_stage: 'delivered' });
      expect(stages(again).slice(0, 2)).toEqual([['delivered', undefined], ['out_for_delivery', undefined]]);
    }
  });
  it('preserves epoch clocks and allows provider completion', () => {
    const result = parseZto(found(), number);
    expect(result).toMatchObject({ current_stage: 'delivered', history_truncated: true,
      last_update: '2031-04-18T12:00:00Z', events: [{ stage: 'delivered' }, { stage: 'out_for_delivery' }] });
    const moving = found(); moving.result.items[0]!.traces = [
      { traceTime: Date.UTC(2031, 3, 17, 8), traceTypeCode: 'TRANSITING', traceTypeDesc: '运输中', traceSiteName: 'Example hub', traceDescText: 'PRIVATE' }];
    expect(parseZto(moving, number)).toMatchObject({ status: 'in_transit', current_stage: 'in_transit', current_stage_source: 'carrier_map',
      events: [{ stage: 'in_transit', stage_source: 'carrier_map' }] });
    for (const [code, stage] of [['RECEIVED', 'accepted'], ['ARRIVED', 'ready_for_pickup'], ['ABNORMAL', 'exception']] as const) {
      moving.result.items[0]!.traces[0]!.traceTypeCode = code;
      expect(parseZto(moving, number)).toMatchObject({ current_stage: stage, current_stage_source: 'carrier_map' });
    }
    // A hub sending the parcel back starts the return; the sender has not had it back.
    moving.result.items[0]!.traces[0]!.traceTypeCode = 'RETURNED';
    moving.result.items[0]!.traces[0]!.traceTypeDesc = '已退回';
    expect(parseZto(moving, number)).toMatchObject({ status: 'exception', current_stage: 'exception', current_stage_source: 'carrier_map',
      events: [{ description: 'Being returned to the sender', stage: 'exception' }] });
    expect(statusMap.stage('RETURNED', '已退回')).toBe('exception');
    // A trace type's label in Chinese shows in English; a type the map does not know keeps its label.
    expect(result).toMatchObject({ last_status_text: 'Signed for', events: [{ description: 'Signed for' }, { description: 'Out for delivery' }] });
    moving.result.items[0]!.traces[0]!.traceTypeCode = 'RETURNING';
    moving.result.items[0]!.traces[0]!.traceTypeDesc = '退回件';
    expect(parseZto(moving, number).events).toMatchObject([{ description: '退回件' }]);
    const clock = found(); clock.result.items[0]!.traces[0]!.traceTime = NaN;
    expect(() => parseZto(clock, number)).toThrow(expect.objectContaining({ kind: 'schema' }));
  });
  it('keeps a parcel a transit warehouse sends on under a new number in transit, and one a warehouse only signs for delivered', () => {
    const signed = (traceDescText: string, chinese = false) => {
      const told = found(); told.result.items[0]!.traces[1]!.traceDescText = traceDescText;
      return parseZto(told, number, chinese);
    };
    const sentence = '您的包裹已送达【示例中转仓】，将由中转仓换单发往目的地，如有疑问请电联网点【示例网点】，咨询电话：【0000-0000000】';
    const english = signed(sentence), chinese = signed(sentence, true), before = signed('PRIVATE'), beforeChinese = signed('PRIVATE', true);
    const wording = 'At the transit warehouse, which sends it on under a new number', clause = '您的包裹已送达中转仓，将由中转仓换单发往目的地';
    for (const [result, description] of [[english, wording], [chinese, clause]] as const) {
      expect(result).toMatchObject({ status: 'in_transit', current_stage: 'in_transit', current_stage_source: 'carrier_map', last_status_text: description });
      expect(result.events?.[0]).toMatchObject({ description, original_description: sentence, provider_code: 'SIGNED', stage: 'in_transit', location: 'Example depot' });
      expect(statusMapAnswer({ carrier: 'zto', providerCode: 'SIGNED', description })).toEqual({ kind: 'mapped', stage: 'in_transit' });
    }
    for (const other of ['您的快件已签收，签收人：【示例中转仓】', '您的包裹已送达【示例中转仓】，如有疑问请电联网点【示例网点】', '您的快件已送达，签收人：转运仓代收']) {
      expect(signed(other), other).toMatchObject({ status: 'delivered', current_stage: 'delivered', last_status_text: 'Signed for' });
    }
    // Its row takes over the one stored as a delivery, in either language, and no other scan's.
    const policy = sameInstantIdentityPolicy('zto', { supportsScanMatching: true })!;
    const row = (result: typeof english, index = 0) => { const event = result.events![index]!;
      return { time: event.time!, stage: event.stage ?? '', description: event.description ?? '', location: event.location ?? '', providerCode: event.provider_code ?? '' }; };
    for (const incoming of [english, chinese]) {
      for (const stored of [before, beforeChinese, english, chinese]) expect(policy.matches!(row(incoming), row(stored))).toBe(true);
      expect(policy.matches!(row(incoming), { ...row(before), location: 'Another depot' })).toBe(false);
      expect(policy.matches!(row(incoming), row(before, 1))).toBe(false);
    }
    expect(policy.matches!(row(before), row(english))).toBe(false);
  });
  it("tells an arrival and a departure for the next site from ZTO's sentence, and takes over the row stored as in transit", () => {
    const moved = (rows: [site: string, sentence: string][], chinese = false) => parseZto({ status: true, statusCode: 'E0000', result: { items: [{ billCode: number,
      traces: rows.map(([traceSiteName, traceDescText], hour) => ({ traceTime: Date.UTC(2031, 3, 17, hour), traceTypeCode: 'TRANSITING', traceTypeDesc: '运输中', traceSiteName, traceDescText })).reverse() }] } }, number, chinese);
    const help = '（如遇物流问题请拨打专属电话：0000-0000000为您解决，关注【中通快递】微信公众号，获取实时物流信息，反馈问题更快捷）';
    const trail: [string, string][] = [['示例一部', '快件已发往 示例转运中心'], ['示例转运中心', '快件已到达 示例转运中心'], ['示例转运中心', '快件已发往 样本中通立通分拨'],
      ['样本中通立通分拨', `快件已到达 样本中通立通分拨${help}`], ['样本中通立通分拨', `快件已发往 样本二部${help}`], ['样本二部', '快件已到达 样本二部']];
    const english = moved(trail), chinese = moved(trail, true);
    const words = ['Left a carrier facility for 示例转运中心', 'Arrived at a sorting center', 'Left the sorting center for 样本中通立通分拨', 'Arrived at a sorting center',
      'Left the sorting center for 样本二部', 'Arrived at a carrier facility'];
    expect(english.events!.map((event) => event.description).reverse()).toEqual(words);
    expect(chinese.events!.map((event) => event.description).reverse()).toEqual(trail.map(([, sentence]) => sentence.replace(help, '')));
    expect(english).toMatchObject({ status: 'in_transit', current_stage: 'in_transit', last_status_text: 'Arrived at a carrier facility' });
    expect(english.events![2]).toMatchObject({ location: '样本中通立通分拨', original_description: trail[3]![1], provider_code: 'TRANSITING', stage: 'in_transit', stage_source: 'carrier_map' });
    // Any other sentence keeps the type's label.
    for (const other of ['航班已落地，快件到达【示例转运中心】', '快件已到达 示例 转运中心', '快件已到达', 'PRIVATE']) {
      expect(moved([['示例转运中心', other]]).events, other).toMatchObject([{ description: 'In transit' }]);
      expect(moved([['示例转运中心', other]], true).events, other).toMatchObject([{ description: '运输中' }]);
    }
    const policy = sameInstantIdentityPolicy('zto', { supportsScanMatching: true })!;
    const row = (event: NonNullable<typeof english.events>[number]) => ({ stage: event.stage ?? '', description: event.description ?? '', location: event.location ?? '', providerCode: event.provider_code ?? '' });
    english.events!.forEach((event, index) => {
      const pair = [row(event), row(chinese.events![index]!)] as const;
      expect(policy.matches!(pair[0], pair[1])).toBe(true);
      expect(policy.matches!(pair[1], pair[0])).toBe(true);
      for (const incoming of pair) {
        for (const description of ['In transit', '运输中']) {
          expect(policy.matches!(incoming, { ...incoming, description })).toBe(true);
          expect(policy.matches!(incoming, { ...incoming, description, location: '另一网点' })).toBe(false);
          expect(policy.matches!({ ...incoming, description }, incoming)).toBe(false);
        }
        expect(statusMapAnswer({ carrier: 'zto', providerCode: 'TRANSITING', description: incoming.description })).toEqual({ kind: 'mapped', stage: 'in_transit' });
      }
    });
    // Two scans of one site at one second stay two: a departure never takes over an arrival's row.
    const [left, arrived] = [row(english.events![1]!), row(english.events![2]!)];
    expect(policy.matches!(left, arrived)).toBe(false);
    expect(policy.matches!(row(chinese.events![1]!), arrived)).toBe(false);
  });
  it('is on its way to an address in China, but on a return or once a transit warehouse sends it on', () => {
    const going = (code: string, label: string, sentence: string) => { const told = found();
      Object.assign(told.result.items[0]!.traces[1]!, { traceTypeCode: code, traceTypeDesc: label, traceDescText: sentence });
      return finishAdapterAnswer('zto', parseZto(told, number)).destination_country; };
    expect(going('SIGNED', '签收', 'PRIVATE')).toBe('CN');
    expect(going('RETURNED', '已退回', 'PRIVATE')).toBeUndefined();
    expect(going('SIGNED', '签收', '您的包裹已送达【示例中转仓】，将由中转仓换单发往目的地')).toBeUndefined();
  });
  it("reads a forwarder's rows, which ZTO copies without a type or a label, by their sentence", () => {
    const row = (hour: number, traceDescText: string | null) => ({ traceTime: Date.UTC(2031, 3, 16, hour), traceTypeCode: null, traceTypeDesc: null, traceSiteName: null, traceDescText });
    const read = (...traces: unknown[]) => parseZto({ status: true, statusCode: 'E0000', result: { items: [{ billCode: number, traces }] } }, number);
    const landed = row(7, '[中国]干线航班落地[中国国际机场]'), left = row(3, '[日本][东京]干线航班起飞[日本国际机场]');
    const result = read(landed, left);
    expect(result).toMatchObject({ status: 'in_transit', current_stage: 'in_transit', last_status_text: '[中国]干线航班落地[中国国际机场]' });
    expect(result.events).toEqual([
      { time: '2031-04-16T07:00:00Z', description: '[中国]干线航班落地[中国国际机场]', location: '中国', stage: 'in_transit', stage_source: 'carrier_map' },
      { time: '2031-04-16T03:00:00Z', description: '[日本][东京]干线航班起飞[日本国际机场]', location: '日本', stage: 'in_transit', stage_source: 'carrier_map' }]);
    // ZTO's own traces follow them.
    expect(read(...found().result.items[0]!.traces, landed, left).events?.map((event) => event.stage)).toEqual(['delivered', 'out_for_delivery', 'in_transit', 'in_transit']);
    // A sentence nothing reads has no stage; a row without one is malformed.
    expect(read(row(5, '示例说明')).events).toEqual([{ time: '2031-04-16T05:00:00Z', description: '示例说明' }]);
    expect(() => read(row(5, null))).toThrow(expect.objectContaining({ kind: 'schema' }));
    for (const wording of [landed.traceDescText!, left.traceDescText!]) {
      expect(statusMapAnswer({ carrier: 'zto', providerCode: null, description: wording })).toEqual({ kind: 'mapped', stage: 'in_transit' });
    }
  });
  it("keeps ZTO's Chinese labels for a reader of Chinese, and a trace read in either language keeps its row", async () => {
    const carrier = adapter({ ...environment(), fetcher: vi.fn<typeof fetch>(async () => reply(found())) });
    const english = await carrier.track({ number });
    const chinese = await carrier.track({ number, language: 'zh-Hans-CN' });
    expect(chinese).toMatchObject({ last_status_text: '签收', events: [{ description: '签收' }, { description: '派件' }] });
    expect(english).toMatchObject({ last_status_text: 'Signed for', events: [{ description: 'Signed for' }, { description: 'Out for delivery' }] });
    for (const language of ['en', 'de-DE', 'ko', '']) expect(await carrier.track({ number, language })).toEqual(english);
    const unworded = (result: typeof english) => ({ ...result, last_status_text: '', events: result.events?.map(event => ({ ...event, description: '' })) });
    expect(unworded(chinese)).toEqual(unworded(english));
    const policy = sameInstantIdentityPolicy('zto', { supportsScanMatching: true })!;
    const row = (event: NonNullable<typeof english.events>[number]) => ({ time: event.time!, stage: event.stage ?? '',
      description: event.description ?? '', location: event.location ?? '', providerCode: event.provider_code ?? '' });
    chinese.events?.forEach((event, index) => {
      const other = english.events![index]!;
      expect(statusMapAnswer({ carrier: 'zto', providerCode: event.provider_code!, description: event.description! }))
        .toEqual(statusMapAnswer({ carrier: 'zto', providerCode: other.provider_code!, description: other.description! }));
      expect(policy.matches!(row(event), row(other))).toBe(true);
      expect(policy.matches!(row(other), row(event))).toBe(true);
      expect(policy.matches!(row(event), { ...row(other), location: 'Another depot' })).toBe(false);
      expect(policy.matches!(row(event), { ...row(other), providerCode: 'TRANSITING' })).toBe(false);
    });
  });
  it('keeps verification, throttles, empty history and malformed replies distinct', () => {
    expect(() => parseZto(challenge, number)).toThrow(expect.objectContaining({ kind: 'challenge' }));
    expect(() => parseZto({ ...challenge, statusCode: '10202', message: '' }, number)).toThrow(expect.objectContaining({ kind: 'challenge' }));
    expect(() => parseZto({ ...challenge, message: '访问频繁' }, number)).toThrow(expect.objectContaining({ kind: 'rate_limited' }));
    const empty = found(); empty.result.items[0]!.traces = [];
    expect(() => parseZto(empty, number)).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    for (const value of [null, [], {}, { status: true, statusCode: 'E0000', result: null }]) expect(() => parseZto(value, number)).toThrow(expect.objectContaining({ kind: 'schema' }));
  });
  it('keeps HTTP recognition HTTP-only and records challenge recovery', async () => {
    const env = environment(), recorded: unknown[] = [];
    const browserFetcher = vi.fn<typeof fetch>(async (_url, init) => {
      expect(JSON.parse(String(init?.body))).toMatchObject({ skipHttp: true, captureResponses: [API] });
      expect(init?.signal).toBeDefined();
      return reply({ tier: 3, statusCode: 200, html: '', capturedResponses: [capture(challenge), capture(found())] });
    });
    const carrier = adapter({ ...env, trawl: new TrawlClient('http://browser.test', browserFetcher),
      recorder: { ...NOOP_RECORDER, step: event => { recorded.push(event); } } });
    await expect(carrier.recognize!(number)).rejects.toMatchObject({ kind: 'challenge' });
    expect(browserFetcher).not.toHaveBeenCalled();
    // Recognition's request is a recorded step too.
    expect(recorded.splice(0)).toMatchObject([{ step: 'direct', outcome: 'challenge' }]);
    await expect(carrier.track({ number }, { budgetMs: 8000 })).resolves.toMatchObject({ current_stage: 'delivered', history_truncated: true });
    // With a browser service, tracking starts there: the gateway asks every caller to verify first.
    expect(recorded).toEqual([expect.objectContaining({ step: 'trawl', outcome: 'ok' })]);
    expect(env.fetcher).toHaveBeenCalledOnce();
    expect(JSON.parse(String(env.fetcher.mock.calls[0]![1]!.body))).toEqual({ items: [{ billCode: number }] });
  });
  it('refuses unbound captures, final rejections and incomplete bodies', async () => {
    for (const [captures, kind] of [
      [[capture(found(), 200, other)], 'challenge'], [[capture(found()), capture(challenge)], 'challenge'],
      [[{ ...capture(found()), truncated: true }], 'transport'], [[capture(found(), 429)], 'rate_limited'], [[capture(found(), 403)], 'challenge'],
    ] as const) {
      const trawl = new TrawlClient('http://browser.test', async () => reply({ tier: 3, statusCode: 200, html: '', capturedResponses: captures }));
      await expect(adapter({ ...environment(), trawl }).track({ number }, { budgetMs: 8000 })).rejects.toMatchObject({ kind });
    }
    const env = environment();
    await expect(adapter(env).track({ number }, { signal: AbortSignal.abort(new Error('cancelled')) })).rejects.toThrow('cancelled');
    expect(env.fetcher).not.toHaveBeenCalled();
    // Without a browser service the gateway is still asked, and its challenge goes to provider fallback.
    await expect(adapter(env).track({ number }, { budgetMs: 8000 })).rejects.toMatchObject({ kind: 'challenge' });
    expect(env.fetcher).toHaveBeenCalledOnce();
  });
  it('says why the browser page stayed challenged, as the service helper labels it', async () => {
    const lookup = (captures: unknown[], reason?: string) => adapter({ ...environment(), trawl: new TrawlClient('http://browser.test',
      async () => reply({ tier: 3, statusCode: 200, html: '', capturedResponses: captures, timings: [{ tier: 3, status: 'success', durationMs: 1, reason }] })),
    }).track({ number }, { budgetMs: 8000 });
    for (const [outcome, reason] of [['unsolved', 'puzzle_unsolved'], ['solver_unavailable', 'solver_unavailable'],
      ['refused', 'verification_refused'], ['deadline', 'verification_unfinished'], ['no_puzzle', 'puzzle_missing']]) {
      await expect(lookup([capture(challenge)], `zto-${outcome}`)).rejects.toMatchObject({ kind: 'challenge', reason });
    }
    await expect(lookup([], 'zto-no_puzzle')).rejects.toMatchObject({ kind: 'challenge', reason: 'puzzle_missing' });
    await expect(lookup([capture(found(), 403)], 'zto-reply_failed')).rejects.toMatchObject({ kind: 'challenge', reason: 'api_denied', status: 403 });
    for (const reason of [undefined, 'zto-constructor', 'ZTO browser retrieval failed']) {
      const error = await lookup([capture(challenge)], reason).catch((caught: unknown) => caught);
      expect(error).toMatchObject({ kind: 'challenge' });
      expect((error as { reason?: string }).reason).toBeUndefined();
    }
    await expect(lookup([capture({ ...challenge, message: '访问频繁' })], 'zto-rate_limited')).rejects.toMatchObject({ kind: 'rate_limited' });
  });
});
