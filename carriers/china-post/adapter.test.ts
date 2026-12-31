import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { AdapterRegistry } from '../../core/adapter/index.js';
import { carrierDefinition } from '../../core/catalog/index.js';
import { statusMapAnswer } from '../../core/catalog/statusMaps.js';
import { detectCarrierMatch } from '../../core/detection/index.js';
import { classifyWording } from '../../core/status/index.js';
import { normalizeStatusWording } from '../../core/status/statusMap.js';
import { scanTemplate } from '../../core/status/templates.js';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { TrawlClient } from '../../core/transport/index.js';
import { REGISTRY } from '../../generated/registry.js';
import { adapter } from './adapter.js';
import { CHINA_POST_APP_API, CHINA_POST_CHECK_PATH, CHINA_POST_TRACE_PATH } from './app.js';
import { chinaPostAcceptedAbroad, chinaPostCodeStatus, chinaPostEnglish, chinaPostExportCustomsRows, chinaPostRelayedRow, chinaPostRelayedStage, chinaPostStateStatus, statusMap } from './status.js';
import { CHINA_POST_WEB_FLAG, CHINA_POST_WEB_TRACE } from './web.js';
import statuses from './statuses.json' with { type: 'json' };

const NUMBER = 'LZ123456785CN';
const BODY = JSON.stringify({ mailNo: NUMBER });
const HOST_USER_AGENT = 'ChinaPostTest/1.0';
const text = (name: string) => readFileSync(new URL(`./fixtures/${name}.json`, import.meta.url), 'utf8');
const json = (body: string, status = 200, headers: Record<string, string> = {}) =>
  new Response(body, { status, headers: { 'Content-Type': 'application/json;charset=UTF-8', ...headers } });

/** Answers the check step and the trace with the given replies, in order. */
function transport(...replies: (() => Response)[]) {
  return vi.fn<typeof fetch>(async (_input, init) => {
    init?.signal?.throwIfAborted();
    const next = replies.shift();
    if (!next) throw new Error('unexpected request');
    return next();
  });
}

const open = () => json(text('check-open'));
const instance = (fetcher: typeof fetch) =>
  adapter({ fetcher, env: {}, userAgent: HOST_USER_AGENT, recorder: NOOP_RECORDER, trawl: null, browserExecutablePath: null });

describe('China Post adapter', () => {
  it('is the registered direct adapter for Chinese S10 numbers', () => {
    expect(REGISTRY.carriers['china-post']).toBe('china-post');
    expect(carrierDefinition('china-post').tracking).toMatchObject({ adapter: 'china-post', localClocks: true });
    expect(detectCarrierMatch(NUMBER)).toMatchObject({ carrier: 'china-post', confidence: 'high' });
    const registry = new AdapterRegistry(REGISTRY, { fetcher: transport(), env: {}, recorder: NOOP_RECORDER, trawl: null, browserExecutablePath: null });
    expect(registry.for('china-post')?.steps).toEqual(['direct', 'trawl']);
  });

  it('signs a check step then the trace, and returns the bound history', async () => {
    const fetcher = transport(open, () => json(text('delivered')));
    const result = await instance(fetcher).track({ number: 'lz123456785cn' });
    expect(result).toMatchObject({ status: 'delivered', current_stage: 'delivered', destination_country: 'US', history_truncated: true });
    expect(fetcher).toHaveBeenCalledTimes(2);
    const signatures = new Set<string>();
    for (const [index, path] of [CHINA_POST_CHECK_PATH, CHINA_POST_TRACE_PATH].entries()) {
      const [url, init] = fetcher.mock.calls[index]!;
      const headers = new Headers(init?.headers);
      expect(url).toBe(`${CHINA_POST_APP_API}${path}`);
      expect(init).toMatchObject({ method: 'POST', body: BODY, redirect: 'error' });
      // The included key signs each path; the signer's vectors are in app.test.ts.
      const signature = headers.get('user-sign')!;
      expect(signature).toMatch(/^[A-Za-z0-9+/]{43}=$/);
      signatures.add(signature);
      expect(headers.get('user-channel')).toBe('APP');
      expect(headers.get('content-type')).toBe('application/json;charset=UTF-8');
      expect(headers.get('user-agent')).toBe(HOST_USER_AGENT);
      expect(headers.get('cookie')).toBeNull();
    }
    expect(signatures.size).toBe(2);
  });

  it('returns the scans in China Post\'s words, and no map or staff data', async () => {
    const result = await instance(transport(open, () => json(text('returned')))).track({ number: NUMBER });
    expect(result).toMatchObject({ current_stage: 'returned', last_status_text: 'Returned' });
    expect(result.events?.[0]).toMatchObject({ description: 'Returned', original_description: expect.stringContaining('快递员') });
    expect(JSON.stringify(result)).not.toMatch(/PRIVATE_(?!SIGNER|COURIER)|0\.00000|example\.invalid/);
  });

  it('rejects numbers outside its scope before any request', async () => {
    const fetcher = transport();
    for (const number of ['LZ123456780CN', 'LZ123456780FR', '1100000000000', 'XX12']) {
      await expect(instance(fetcher).track({ number })).rejects.toMatchObject({ kind: 'invalid_input' });
    }
    expect(fetcher).not.toHaveBeenCalled();
  });

  it("asks the app alone about a number issued abroad, and no browser once it knows nothing of it", async () => {
    const closed = transport(() => json('{"code":"000000","info":3,"msg":"SUCCESS"}'));
    const browserFetcher = vi.fn<typeof fetch>();
    const tracker = adapter({ fetcher: closed, env: {}, recorder: NOOP_RECORDER,
      trawl: new TrawlClient('http://browser.test', browserFetcher), browserExecutablePath: null });
    await expect(tracker.track({ number: 'BZ999999995US' })).rejects.toMatchObject({ kind: 'indeterminate' });
    expect(closed).toHaveBeenCalledTimes(1);
    expect(browserFetcher).not.toHaveBeenCalled();
    const held = transport(open, () => json(text('delivered').replaceAll(NUMBER, 'BZ999999995US')));
    await expect(instance(held).track({ number: 'BZ999999995US' })).resolves.toMatchObject({ current_stage: 'delivered' });
  });

  it('stops at the check step when the app would', async () => {
    const phone = transport(() => json('{"code":"000000","info":2,"msg":"SUCCESS"}'));
    await expect(instance(phone).track({ number: NUMBER })).rejects.toMatchObject({ kind: 'input_required' });
    expect(phone).toHaveBeenCalledTimes(1);
    const closed = transport(() => json('{"code":"000000","info":3,"msg":"SUCCESS"}'));
    await expect(instance(closed).track({ number: NUMBER })).rejects.toMatchObject({ kind: 'indeterminate' });
    expect(closed).toHaveBeenCalledTimes(1);
    const refused = transport(() => json(text('signature-refused')));
    await expect(instance(refused).track({ number: NUMBER })).rejects.toMatchObject({ kind: 'challenge' });
  });

  it('asks the check step about a ZS number and reports its phone request', async () => {
    const phone = transport(() => json('{"code":"000000","info":2,"msg":"SUCCESS"}'));
    await expect(instance(phone).track({ number: 'ZS00000000001' }))
      .rejects.toMatchObject({ kind: 'input_required', field: 'recipient verification' });
    expect(phone).toHaveBeenCalledTimes(1);
    expect(JSON.parse(String(phone.mock.calls[0]![1]?.body))).toEqual({ mailNo: 'ZS00000000001' });
    const closed = transport(() => json('{"code":"000000","info":3,"msg":"SUCCESS"}'));
    await expect(instance(closed).track({ number: 'ZS00000000001' })).rejects.toMatchObject({ kind: 'indeterminate' });
  });

  it('recognizes a ZS number China Post holds from the phone request alone', async () => {
    const zc = transport(() => json('{"code":"000000","info":2,"msg":"SUCCESS"}'));
    await expect(instance(zc).recognize!('ZC00000000001')).resolves.toEqual({ known: true, lastActivityAt: null });
    expect(JSON.parse(String(zc.mock.calls[0]![1]?.body))).toEqual({ mailNo: 'ZC00000000001' });
    const za = transport(() => json('{"code":"000000","info":2,"msg":"SUCCESS"}'));
    await expect(instance(za).recognize!('ZA00000000001')).resolves.toEqual({ known: true, lastActivityAt: null });
    expect(JSON.parse(String(za.mock.calls[0]![1]?.body))).toEqual({ mailNo: 'ZA00000000001' });
    const ph = transport(() => json('{"code":"000000","info":2,"msg":"SUCCESS"}'));
    await expect(instance(ph).recognize!('PH00000000001')).resolves.toEqual({ known: true, lastActivityAt: null });
    expect(JSON.parse(String(ph.mock.calls[0]![1]?.body))).toEqual({ mailNo: 'PH00000000001' });
    const xa = transport(() => json('{"code":"000000","info":2,"msg":"SUCCESS"}'));
    await expect(instance(xa).recognize!('XA00000000001')).resolves.toEqual({ known: true, lastActivityAt: null });
    expect(JSON.parse(String(xa.mock.calls[0]![1]?.body))).toEqual({ mailNo: 'XA00000000001' });
    const ne = transport(() => json('{"code":"000000","info":2,"msg":"SUCCESS"}'));
    await expect(instance(ne).recognize!('NE00000000001')).resolves.toEqual({ known: true, lastActivityAt: null });
    const phone = transport(() => json('{"code":"000000","info":2,"msg":"SUCCESS"}'));
    await expect(instance(phone).recognize!('ZS00000000001')).resolves.toEqual({ known: true, lastActivityAt: null });
    expect(phone).toHaveBeenCalledTimes(1);
    // "No information" answers unissued and unscanned numbers alike.
    const closed = transport(() => json('{"code":"000000","info":3,"msg":"SUCCESS"}'));
    await expect(instance(closed).recognize!('ZS00000000001')).rejects.toMatchObject({ kind: 'indeterminate' });
    const fetcher = transport();
    await expect(instance(fetcher).recognize!('ZS0000000001')).resolves.toEqual({ known: false });
    expect(fetcher).not.toHaveBeenCalled();
    await expect(instance(transport(open, () => json(text('delivered')))).recognize!(NUMBER)).resolves.toMatchObject({ known: true });
    // Recognition's request is a recorded step.
    const step = vi.fn();
    await adapter({ fetcher: transport(open, () => json(text('delivered'))), env: {}, userAgent: HOST_USER_AGENT,
      recorder: { ...NOOP_RECORDER, step }, trawl: null, browserExecutablePath: null }).recognize!(NUMBER);
    expect(step).toHaveBeenCalledWith(expect.objectContaining({ carrier: 'china-post', step: 'direct', outcome: 'ok' }));
  });

  it.each([
    ['no-information', 'indeterminate', 'NoHistoryError'],
    ['trace-not-opened', 'indeterminate', 'IndeterminateError'],
    ['signature-refused', 'challenge', 'ChallengeError'],
  ])('keeps the %s trace reply %s instead of not found', async (name, kind, type) => {
    await expect(instance(transport(open, () => json(text(name)))).track({ number: NUMBER })).rejects.toMatchObject({ kind, name: type });
  });

  it('rejects another shipment and malformed replies', async () => {
    const other = text('delivered').replaceAll(NUMBER, 'LZ000000005CN');
    await expect(instance(transport(open, () => json(other))).track({ number: NUMBER })).rejects.toMatchObject({ kind: 'schema' });
    await expect(instance(transport(open, () => json('{"code":"000000"'))).track({ number: NUMBER })).rejects.toMatchObject({ kind: 'schema' });
    await expect(instance(transport(() => json('[]'))).track({ number: NUMBER })).rejects.toMatchObject({ kind: 'schema' });
  });

  it('treats a web page in place of JSON as a challenge', async () => {
    const page = () => new Response('<!DOCTYPE html><html><title>安全验证</title></html>', { headers: { 'Content-Type': 'text/html' } });
    await expect(instance(transport(page)).track({ number: NUMBER })).rejects.toMatchObject({ kind: 'challenge' });
    await expect(instance(transport(open, page)).track({ number: NUMBER })).rejects.toMatchObject({ kind: 'challenge' });
    for (const fragment of ['<script>location.href="/verify"</script>', '<body>blocked</body>']) {
      const reply = () => new Response(fragment, { headers: { 'Content-Type': 'text/html' } });
      await expect(instance(transport(open, reply)).track({ number: NUMBER }), fragment).rejects.toMatchObject({ kind: 'challenge' });
    }
    // The ems.com.cn firewall's block page arrives with HTTP 405.
    const blocked = () => new Response('<html><title>405</title><body>您的访问被阻断。应用防火墙会尽快进行分析和确认。</body></html>',
      { status: 405, headers: { 'Content-Type': 'text/html' } });
    await expect(instance(transport(blocked)).track({ number: NUMBER })).rejects.toMatchObject({ kind: 'challenge' });
    await expect(instance(transport(open, blocked)).track({ number: NUMBER })).rejects.toMatchObject({ kind: 'challenge' });
    const refused = () => new Response('<html><title>error</title></html>', { status: 405, headers: { 'Content-Type': 'text/html' } });
    await expect(instance(transport(refused)).track({ number: NUMBER })).rejects.toMatchObject({ kind: 'transport', status: 405 });
  });

  it.each([
    [401, {}, { kind: 'challenge' }],
    [403, {}, { kind: 'challenge' }],
    [404, {}, { kind: 'transport', status: 404 }],
    [410, {}, { kind: 'transport', status: 410 }],
    [429, { 'Retry-After': '120' }, { kind: 'rate_limited', status: 429, retryAfterMs: 120_000 }],
    [500, {}, { kind: 'indeterminate', status: 500 }],
    [502, {}, { kind: 'indeterminate', status: 502 }],
    [503, {}, { kind: 'maintenance', status: 503 }],
  ])('maps HTTP %i without forwarding the signed request', async (status, headers, expected) => {
    const body = '{"code":"500","msg":"PRIVATE_BODY"}';
    for (const fetcher of [transport(() => json(body, status, headers)), transport(open, () => json(body, status, headers))]) {
      const error = await instance(fetcher).track({ number: NUMBER }).catch((caught: unknown) => caught);
      expect(error).toMatchObject(expected);
      expect(JSON.stringify(error)).not.toMatch(/PRIVATE_BODY|USER-SIGN|user-sign|mailNo/);
      expect((error as Error).cause).toBeUndefined();
      expect(error).not.toHaveProperty('request');
      expect(error).not.toHaveProperty('diagnostics');
    }
  });

  it('reports a network failure as transport without its cause', async () => {
    const fetcher = vi.fn<typeof fetch>(async () => { throw new TypeError('fetch failed PRIVATE_SOCKET'); });
    const error = await instance(fetcher).track({ number: NUMBER }).catch((caught: unknown) => caught);
    expect(error).toMatchObject({ kind: 'transport' });
    expect((error as Error).cause).toBeUndefined();
    expect(String((error as Error).message)).not.toContain('PRIVATE');
  });

  it('sends nothing for an aborted lookup and stops at once when aborted', async () => {
    const fetcher = transport();
    await expect(instance(fetcher).track({ number: NUMBER }, { signal: AbortSignal.abort(new Error('cancelled')) })).rejects.toThrow('cancelled');
    expect(fetcher).not.toHaveBeenCalled();

    const controller = new AbortController();
    const signals: AbortSignal[] = [];
    const stalled = vi.fn<typeof fetch>((_input, init) => new Promise<Response>((_, reject) => {
      signals.push(init!.signal!);
      init!.signal!.addEventListener('abort', () => reject(init!.signal!.reason), { once: true });
    }));
    const pending = instance(stalled).track({ number: NUMBER }, { signal: controller.signal });
    await vi.waitFor(() => expect(stalled).toHaveBeenCalledTimes(1));
    controller.abort(new Error('cancelled'));
    await expect(pending).rejects.toThrow('cancelled');
    expect(signals.every((signal) => signal.aborted)).toBe(true);
    expect(stalled).toHaveBeenCalledTimes(1);
  });

  it('ends the lookup when its budget is spent', async () => {
    const stalled = vi.fn<typeof fetch>((_input, init) => new Promise<Response>((_, reject) => {
      init!.signal!.addEventListener('abort', () => reject(init!.signal!.reason), { once: true });
    }));
    await expect(instance(stalled).track({ number: NUMBER }, { budgetMs: 20 })).rejects.toMatchObject({ kind: 'budget' });
    expect(stalled).toHaveBeenCalledTimes(1);
    await expect(instance(transport()).track({ number: NUMBER }, { budgetMs: 0 })).rejects.toMatchObject({ kind: 'budget' });
  });

  it.each([
    ['phone gate', [() => json('{"code":"000000","info":2}')], 'input_required'],
    ['empty check', [() => json('{"code":"000000","info":3}')], 'indeterminate'],
    ['empty trace', [open, () => json('{"code":"000000","info":null}')], 'indeterminate'],
  ] as const)('recovers the app %s through the anonymous preview and keeps its provenance', async (_name, replies, reason) => {
    const number = NUMBER;
    const browserFetcher = vi.fn<typeof fetch>(async (_url, init) => {
      expect(init?.signal).toBeInstanceOf(AbortSignal);
      expect(JSON.parse(String(init?.body))).toMatchObject({ url: `https://www.ems.com.cn/queryList?mailNo=${number}`,
        captureResponses: [CHINA_POST_WEB_FLAG, CHINA_POST_WEB_TRACE] });
      return json(JSON.stringify({ tier: 3, status: 'success', statusCode: 200, html: '', capturedResponses: [{
        url: CHINA_POST_WEB_TRACE, status: 200, trackingNumberSubmitted: number, headers: {},
        body: JSON.stringify({ success: true, match: true, scans: [{ number, time: '2030-01-02 12:30', code: 'O_051', state: '到达境外目的地' }] }),
      }] }));
    });
    const step = vi.fn(), lookup = vi.fn();
    const carrier = adapter({ fetcher: transport(...replies), env: {}, recorder: { step, lookup },
      trawl: new TrawlClient('http://browser.test', browserFetcher), browserExecutablePath: null });
    await expect(carrier.track({ number })).resolves.toMatchObject({ current_stage: 'in_transit', history_truncated: true });
    expect(step.mock.calls.map(([row]) => [row.step, row.outcome])).toEqual([['direct', reason], ['trawl', 'ok']]);
    expect(step.mock.calls[1]![0]).toMatchObject({ fallbackFrom: 'direct', fallbackReason: reason,
      fallbackErrorType: reason === 'indeterminate' ? 'NoHistoryError' : 'InputRequiredError' });
    expect(lookup).toHaveBeenCalledWith(expect.objectContaining({ finalStep: 'trawl', outcome: 'ok' }));
  });

  it.each(['ZS00000000001', 'ZC00000000001', 'ZA00000000001', 'PH00000000001', 'XA00000000001', 'NE00000000001', '9800000000001'])('reads the preview for the domestic number %s without asking the app', async (number) => {
    const fetcher = transport();
    const browserFetcher = vi.fn<typeof fetch>(async () => json(JSON.stringify({ tier: 3, status: 'success', statusCode: 200, html: '',
      capturedResponses: [{ url: CHINA_POST_WEB_TRACE, status: 200, trackingNumberSubmitted: number, headers: {},
        body: JSON.stringify({ success: true, match: true, scans: [{ number, time: '2030-01-02 12:30', code: 'O_051', state: '到达境外目的地' }] }),
      }] })));
    const step = vi.fn(), lookup = vi.fn();
    const carrier = adapter({ fetcher, env: {}, recorder: { step, lookup },
      trawl: new TrawlClient('http://browser.test', browserFetcher), browserExecutablePath: null });
    await expect(carrier.track({ number })).resolves.toMatchObject({ current_stage: 'in_transit', history_truncated: true });
    expect(fetcher).not.toHaveBeenCalled();
    expect(step.mock.calls.map(([row]) => [row.step, row.outcome])).toEqual([['trawl', 'ok']]);
  });

  it('keeps an empty browser answer inconclusive after an empty app answer', async () => {
    const number = NUMBER;
    const browserFetcher = vi.fn<typeof fetch>(async () => json(JSON.stringify({ tier: 3, status: 'success', statusCode: 200,
      html: '', capturedResponses: [{ url: CHINA_POST_WEB_FLAG, status: 200, trackingNumberSubmitted: number, headers: {},
        body: JSON.stringify({ success: false, reason: 'empty' }) }] })));
    const carrier = adapter({ fetcher: transport(() => json('{"code":"000000","info":3}')), env: {}, recorder: NOOP_RECORDER,
      trawl: new TrawlClient('http://browser.test', browserFetcher), browserExecutablePath: null });
    await expect(carrier.track({ number })).rejects.toMatchObject({ kind: 'indeterminate', name: 'NoHistoryError' });
    expect(browserFetcher).toHaveBeenCalledTimes(1);
  });

  it('does not send other inconclusive app failures to the browser', async () => {
    for (const reply of [() => json(text('trace-not-opened')), () => json('{"code":"500","msg":"busy"}', 500)]) {
      const browserFetcher = vi.fn<typeof fetch>();
      const carrier = adapter({ fetcher: transport(open, reply), env: {}, recorder: NOOP_RECORDER,
        trawl: new TrawlClient('http://browser.test', browserFetcher), browserExecutablePath: null });
      await expect(carrier.track({ number: NUMBER })).rejects.toMatchObject({ kind: 'indeterminate' });
      expect(browserFetcher).not.toHaveBeenCalled();
    }
  });

  it('keeps HTTP recognition out of the browser even when the app asks for phone digits', async () => {
    const browserFetcher = vi.fn<typeof fetch>();
    const carrier = adapter({ fetcher: transport(() => json('{"code":"000000","info":2}')), env: {}, recorder: NOOP_RECORDER,
      trawl: new TrawlClient('http://browser.test', browserFetcher), browserExecutablePath: null });
    await expect(carrier.recognize!('ZS00000000001')).resolves.toMatchObject({ known: true });
    expect(browserFetcher).not.toHaveBeenCalled();
  });

  it('keeps an empty HTTP recognition inconclusive without opening the browser', async () => {
    const browserFetcher = vi.fn<typeof fetch>();
    const carrier = adapter({ fetcher: transport(() => json('{"code":"000000","info":3}')), env: {}, recorder: NOOP_RECORDER,
      trawl: new TrawlClient('http://browser.test', browserFetcher), browserExecutablePath: null });
    await expect(carrier.recognize!('ZS00000000001')).rejects.toMatchObject({ kind: 'indeterminate', name: 'NoHistoryError' });
    expect(browserFetcher).not.toHaveBeenCalled();
  });

  it('records the same stage for every mapped code, label and relayed row', () => {
    expect(statuses.carrier).toBe('china-post');
    for (const entry of statuses.entries as { code?: string; wording?: string; stage: string | null }[]) {
      const mapped = entry.code ? chinaPostCodeStatus(entry.code)?.stage
        : chinaPostStateStatus(entry.wording!.replace(/【<office>】$/, ''))?.stage ?? chinaPostRelayedStage(entry.wording!) ?? chinaPostRelayedStage(entry.wording!.replace(/【<office>】$/, ''));
      // A code listed without a stage is a notice the code map leaves alone.
      expect(mapped ?? null, entry.code ?? entry.wording).toBe(entry.stage);
    }
  });

  it("reads an arrival at the destination's customs as waiting there, not as an arrival at an office", () => {
    for (const wording of ['邮件到达【法国】海关【示例】，等待清关', '快件到达【巴西】海关，等待清关']) {
      expect([chinaPostEnglish(wording), chinaPostRelayedStage(wording)], wording).toEqual(['Arrived at customs, awaiting clearance', 'customs']);
      expect(classifyWording(wording, 'pending'), wording).toMatchObject({ stage: 'customs' });
    }
    expect(statusMapAnswer({ carrier: 'china-post', providerCode: null, description: 'Arrived at customs, awaiting clearance' })).toMatchObject({ stage: 'customs' });
    expect(chinaPostRelayedStage('邮件到达【法国】，准备发往【示例】')).toBe('in_transit');
  });

  it("reads an arrival at the origin's customs as waiting for the export clearance", () => {
    for (const wording of ['邮件到达始发地海关【CN】，等待清关', '快件到达始发地海关【示例市】，等待清关', '邮件到达始发地海关，等待清关']) {
      expect([chinaPostEnglish(wording), chinaPostRelayedStage(wording)], wording).toEqual(['Arrived at origin customs, awaiting clearance', 'customs']);
    }
    expect(scanTemplate('china-post', { description: 'Arrived at origin customs, awaiting clearance', stage: 'customs' })?.id).toBe('export_customs');
  });

  it('knows the import declaration as a provider relays it, in the lower case of a review too', () => {
    for (const description of ['Import declaration in progress', 'import declaration in progress']) {
      expect(statusMapAnswer({ carrier: 'unknown', providerCode: null, description }), description).toEqual({ kind: 'mapped', stage: 'customs' });
    }
  });

  it("takes a relayed row's step from its place where the label says less, and the country in it unless the recipient's is another", () => {
    const [arriving, cleared] = ['Arrived 澳大利亚 Import declaration in progress', '澳大利亚 Customs Clearance Completed'];
    const declared = { description: 'Import declaration in progress', stage: 'customs' };
    expect(chinaPostRelayedRow('抵达【US】', arriving, 'US')).toEqual({ ...declared, place: 'US' });
    expect(chinaPostRelayedRow('抵达', arriving)).toEqual({ ...declared, place: 'Australia' });
    const released = { description: 'Import customs clearance completed' };
    expect(chinaPostRelayedRow(`目的国清关完成【${cleared}】`, cleared, 'AU')).toEqual({ ...released, place: 'Australia' });
    expect(chinaPostRelayedRow(`目的国清关完成【${cleared}】`, cleared, 'US')).toEqual({ ...released, place: '' });
    expect(chinaPostRelayedRow('抵达【Shipment Received in Depot】', 'Shipment Received in Depot', 'GB')).toEqual({ description: 'Shipment Received in Depot', place: '' });
    expect(chinaPostRelayedRow('抵达【US】', 'Example Town', 'US')).toEqual({ description: 'Arrival', place: 'Example Town' });
    expect(chinaPostRelayedRow('邮件运输中', 'customs', 'US')).toBeUndefined();
  });

  it('leaves the notice of the delivery day without a stage, by its code and dated wording only', () => {
    for (const description of ['邮件于3月8日投递', '邮件于12月1日投递']) {
      expect(statusMapAnswer({ carrier: 'china-post', providerCode: '705', description }), description)
        .toEqual({ kind: 'intentional_gap', note: expect.stringMatching(/keeps the stage of the scan before it/) });
    }
    expect(statusMapAnswer({ carrier: 'china-post', providerCode: '705', description: '邮件于3月8日投递失败' })).toEqual({ kind: 'unknown' });
    expect(statusMapAnswer({ carrier: 'china-post', providerCode: null, description: '邮件于3月8日投递' })).toEqual({ kind: 'unknown' });
  });

  it("reads an express import's scans within China as it reads mail's", () => {
    for (const [wording, english, stage] of [
      ['快件到达中国海关', "Arrived at China's customs", 'customs'],
      ['快件已在【示例市国际快件营业部】完成分拣，准备发出', 'Sorted and ready to leave', 'in_transit'],
      ['快件离开【示例市国际快件营业部】，正在发往【示例航空中心】，该运输环节由绿色低碳新能源车辆承运，绿色邮政，绿动未来！', 'Departed for the next office', 'in_transit'],
      ['快件离开【示例航空中心】，正在发往航站准备安检', "Departed for the airport's security check", 'in_transit'],
      ['快件已搭乘邮航专机由【示例市】飞往【示例二市】', 'Left on a China Post Airlines flight', 'in_transit'],
      ['快件到达【示例市】，准备发往【示例航空枢纽】', 'Arrived, to leave for the next office', 'in_transit'],
    ] as const) {
      expect([chinaPostEnglish(wording), chinaPostRelayedStage(wording)], wording).toEqual([english, stage]);
      expect(statusMapAnswer({ carrier: 'unknown', providerCode: null, description: wording }), wording).toMatchObject({ stage });
    }
  });

  it('shows the notice of a delay by the weather or another cause in English, without a stage', () => {
    for (const [description, shown] of [
      ['受异常天气影响，快件时限可能有所延长，请您耐心等待', 'Delivery may take longer because of bad weather'],
      ['受台风天气影响，邮件时限可能有所延长。', 'Delivery may take longer because of bad weather'],
      ['受交通管制影响，邮件投递时限可能延长。', 'Delivery may take longer than usual'],
    ] as const) {
      const english = chinaPostEnglish(description);
      expect(english, description).toBe(shown);
      for (const wording of [description, english!]) {
        expect(statusMapAnswer({ carrier: 'china-post', providerCode: null, description: wording }), wording)
          .toEqual({ kind: 'intentional_gap', note: expect.stringMatching(/keeps the stage of the scan before it/) });
      }
    }
    expect(statusMapAnswer({ carrier: 'china-post', providerCode: null, description: '受异常天气影响，邮件投递失败' })).toEqual({ kind: 'unknown' });
  });

  it('shows every state label in English, which its map answers with the same stage', () => {
    for (const entry of statuses.entries as { wording?: string; language?: string; english?: string; stage: string }[]) {
      if (!entry.wording || entry.language === 'en') continue;
      // "Arrival" and "Departure" alone are also the English of an office's scans, so these entries leave it out.
      if (!entry.english && ['Arrival', 'Departure'].includes(chinaPostEnglish(entry.wording) ?? '')) continue;
      expect(entry.english, entry.wording).toBeTruthy();
      expect(chinaPostEnglish(entry.wording), entry.wording).toBe(entry.english);
      expect(statusMap.stage(null, normalizeStatusWording(entry.english!)), entry.english).toBe(entry.stage);
    }
  });

  it("shows a provider's half-translated departure from the office of posting in English", () => {
    expect(chinaPostEnglish('Departed from 收寄点【示例】')).toBe('Departed from the office of posting');
    expect(chinaPostEnglish('离开收寄点【示例】')).toBe('Departed from the office of posting');
    // The destination leg's office of exchange and transit offices abroad.
    expect(chinaPostEnglish('境外进口互换局留存')).toBe('Held at the import office of exchange abroad');
    expect(chinaPostEnglish('境外进口海关放行')).toBe('Released by import customs abroad');
    expect(chinaPostEnglish('根据欧盟海关的要求，您的邮件正在预报关（2023年10月2日起，所有入境欧盟的航空物品类邮件需进行预报关）')).toBe("Being declared in advance to the EU's customs");
    expect(chinaPostEnglish('您的邮件已通过欧盟海关的审核，发往下环节处理')).toBe("Passed the EU customs' review, sent on");
    expect(chinaPostEnglish('到达境外经转局')).toBe('Arrived at a transit office abroad');
    // The destination post's delivery office, as Track123 and 17TRACK relay it without China Post's code.
    expect(chinaPostEnglish('境外投递点留存')).toBe('Held at the delivery office abroad');
    for (const wording of ['到达境外经转局', '离开境外经转局', '境外投递点留存']) expect(chinaPostRelayedStage(wording), wording).toBe('in_transit');
  });

  it('shows the hand-over to the carrier and the ports in English, all in transit', () => {
    for (const [wording, english, code] of [['送交承运商', 'Handed to the carrier', '950'], ['已送交承运商', 'Handed to the carrier', null],
      ['离开口岸', 'Left the border port', '521'], ['到达口岸', 'Arrived at the port', '520']] as const) {
      expect(chinaPostEnglish(wording), wording).toBe(english);
      expect(chinaPostRelayedStage(wording), wording).toBe('in_transit');
      if (code) expect(chinaPostCodeStatus(code), code).toEqual({ status: 'in_transit', stage: 'in_transit' });
    }
  });

  it('reads a relayed delivery left where its text says, and one left at a station, in a locker or with a code as waiting there', () => {
    const left = (text: string) => chinaPostRelayedStage(`您的快件已投至${text}`);
    for (const door of ['家门口', '门口鞋柜', '门口柜子', '水表柜', '前台']) expect(left(`【${door}】，如有疑问请电联快递员【示例】`), door).toBe('delivered');
    for (const place of ['示例驿站', '丰巢快递柜', '示例代收点', '示例便利店']) {
      expect(left(`【${place}】，如有疑问请电联快递员【示例】`), place).toBe('ready_for_pickup');
    }
    expect(left('【示例小区】，请凭取件码领取')).toBe('ready_for_pickup');
  });

  it("reads the flight's landing relayed in Chinese, given once or twice with where it landed", () => {
    expect(chinaPostRelayedStage('飞机进港')).toBe('in_transit');
    expect(chinaPostRelayedStage('飞机进港，飞机进港（到达中转地）')).toBe('in_transit');
    expect(chinaPostRelayedStage('飞机进港，航班取消')).toBeUndefined();
    // Its English is the landing's, as China Post's own row at the same minute shows it.
    expect(chinaPostEnglish('飞机进港，飞机进港（到达中转地）')).toBe('Plane has landed');
  });

  it("reads Track123's relayed EU pre-declaration, an import cancelled abroad and the way back to China", () => {
    expect(chinaPostRelayedStage('根据欧盟海关的要求，您的邮件正在预报关（2023年10月2日起，所有入境欧盟的航空物品类邮件需进行预报关）')).toBe('customs');
    expect(chinaPostRelayedStage('您的邮件已通过欧盟海关的审核，发往下环节处理')).toBe('in_transit');
    expect(chinaPostRelayedStage('境外进口取消（文件不足/不完整/不正确）')).toBe('exception');
    expect(chinaPostRelayedStage('离开境外出口互换局(尚未抵达中国邮政)')).toBe('in_transit');
    expect(chinaPostRelayedStage('已送交承运商')).toBe('in_transit');
    expect(chinaPostRelayedStage('境外进口取消失败')).toBeUndefined();
  });

  it('reads the acceptance of an item from abroad by the country it brackets', () => {
    for (const wording of ['【英国】已收件', '【日本】已收件', '【韩国】已收寄']) {
      expect(chinaPostRelayedStage(wording), wording).toBe('accepted');
      expect(chinaPostEnglish(wording), wording).toBe('Accepted');
    }
    expect(chinaPostAcceptedAbroad('【英国】已收件')).toBe('GB');
    // An office in China is no country, and a courier's own intake there is not China Post's scan.
    expect(chinaPostAcceptedAbroad('【示例市】已收件')).toBeUndefined();
    // The customs there, by the clock as written; without an acceptance abroad the release is China's own.
    const rows = (...wordings: string[]) => wordings.map((wording, at) => ({ wording, wall: wordings.length - at, place: '' }));
    expect([...chinaPostExportCustomsRows(rows('海关放行', '发送到境外海关部门', '【乌克兰】已收件'))]).toEqual([[1, 'UA'], [0, 'UA']]);
    expect(chinaPostExportCustomsRows(rows('海关放行', '【示例市】已收件')).size).toBe(0);
    expect(chinaPostExportCustomsRows(rows('海关放行', '【示例市】已到达', '【英国】已收件')).size).toBe(0);
    expect(chinaPostRelayedStage('【示例市】已收件')).toBeUndefined();
  });

  it('reads a transfer on the way relayed in Chinese in transit, with or without where', () => {
    for (const wording of ['目的地转运【示例】', '目的地转运', '干线中转', '中转站转运中', '邮件在该国内转运中',
      '目的地转运【Received， 【Example DC Center】Your order has been received】']) {
      expect(chinaPostRelayedStage(wording), wording).toBe('in_transit');
    }
    expect(chinaPostEnglish('目的地转运【示例】')).toBe('In transit');
    expect(chinaPostEnglish('中转站转运中')).toBe('In transit');
    expect(chinaPostRelayedStage('目的地转运失败')).toBeUndefined();
  });

  it('shows its relayed transfer within the destination country to readers of other languages as on the way', () => {
    expect(scanTemplate('china-post', { description: '邮件在该国内转运中' })).toEqual({ id: 'on_the_way', language: 'zh' });
    expect(statusMapAnswer({ carrier: 'china-post', description: '邮件在该国内转运中' })).toEqual({ kind: 'mapped', stage: 'in_transit' });
    // A relayed label's English under 17TRACK's own code.
    for (const [description, stage] of [['Received by airline', 'in_transit'], ['Presented to export customs', 'customs'], ['Out for delivery', 'out_for_delivery']] as const) {
      expect(statusMapAnswer({ carrier: 'china-post', providerCode: 'InTransit_Other', description }), description).toEqual({ kind: 'mapped', stage });
    }
    expect(scanTemplate('china-post', { description: 'In transit' })).toEqual({ id: 'on_the_way', language: 'en' });
  });

  it("reads the round relayed in Chinese, alone or as Track123 gives it with its code, the English and the place", () => {
    for (const wording of ['出门投递', '出门投递【XX Dispatching【示例】']) expect(chinaPostRelayedStage(wording), wording).toBe('out_for_delivery');
    expect(chinaPostEnglish('出门投递【XX Dispatching【示例】')).toBe('Out for delivery');
    expect(chinaPostRelayedStage('出门投递失败')).toBeUndefined();
  });

  it('reads the departure from the office of posting relayed in Chinese in transit, with or without the office', () => {
    for (const wording of ['离开收寄点【示例】', '离开收寄点【离开收寄机构【示例】】', '离开收寄点']) expect(chinaPostRelayedStage(wording), wording).toBe('in_transit');
    expect(chinaPostRelayedStage('离开收寄点失败')).toBeUndefined();
    expect(chinaPostRelayedStage('离开收寄点【示例】失败')).toBeUndefined();
  });
});
