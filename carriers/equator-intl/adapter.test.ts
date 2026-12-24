import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { detectCarrierMatch } from '../../core/detection/index.js';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { adapter, EQUATOR_LOOKUP, equatorPayload, EquatorTracker } from './adapter.js';
import { normalizeEquatorNumber, parseEquator } from './parser.js';
import { statusMap } from './status.js';

// The system's own answer for an invented number, and an invented waybill in the layout the tracking page's
// script reads: no Equator waybill is public.
const NUMBER = 'CD990101017';
const UNKNOWN = 'CD2099000000017';
const found = readFileSync(new URL('./fixtures/found-synthetic.json', import.meta.url), 'utf8');
const missing = readFileSync(new URL('./fixtures/not-found.json', import.meta.url), 'utf8');
const response = (body: string, init: ResponseInit = {}) => new Response(body,
  { status: 200, headers: { 'content-type': 'application/json; charset=utf-8' }, ...init });
const lookup = (body: string, init?: ResponseInit, number = UNKNOWN) =>
  new EquatorTracker({ fetcher: vi.fn<typeof fetch>().mockResolvedValue(response(body, init)) }).fetch(number, { budgetMs: 5000 });
type Reply = { data: Record<string, unknown>[]; ddInfo: unknown; tdInfo: unknown };
const reply = (change: (payload: Reply) => void) => {
  const payload = JSON.parse(found) as Reply;
  change(payload);
  return payload;
};

describe('Equator International tracking lookup', () => {
  it('asks the guest page\'s lookup for the whole number through the supplied transport', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(response(found));
    const recorder = { ...NOOP_RECORDER, step: vi.fn(), lookup: vi.fn() };
    const result = await new EquatorTracker({ fetcher, recorder, userAgent: 'SyntheticHost/1.0' }).fetch(' cd-9901 01017 ', { budgetMs: 5000 });
    expect(result.events).toHaveLength(4);
    expect(fetcher).toHaveBeenCalledOnce();
    const [url, init] = fetcher.mock.calls[0]!;
    expect(String(url)).toBe(`${EQUATOR_LOOKUP}?waybill_num=${NUMBER}`);
    expect(init).toMatchObject({ method: 'GET', redirect: 'manual', signal: expect.any(AbortSignal), headers: { 'User-Agent': 'SyntheticHost/1.0' } });
    expect(recorder.step).toHaveBeenCalledWith(expect.objectContaining({ carrier: 'equator-intl', step: 'direct', outcome: 'ok' }));
  });

  it('reads the dated rows newest first on their wall clocks, without estimates or steps not reached', () => {
    const result = parseEquator(equatorPayload(200, found), NUMBER);
    expect(result).toMatchObject({ status: 'in_transit', current_stage: 'in_transit', provider_code: 'arrival',
      last_status_text: '到港时间', last_update: null, last_update_local: '2099-01-23T07:30:00', expected_delivery: null,
      service_name: '美森正班' });
    expect(result.events!.map((event) => [event.local_time, event.provider_code, event.stage])).toEqual([
      ['2099-01-23T07:30:00', 'arrival', 'in_transit'],
      ['2099-01-08', 'actual_atd', 'in_transit'],
      ['2099-01-03T16:05:00', 'warehousing', 'accepted'],
      ['2099-01-01T09:12:40', 'receiving_orders', 'registered'],
    ]);
  });

  it('needs the reply to name the number: the booking row is enough, another waybill is not', () => {
    // Older orders give empty order fields; the booking row still names the waybill.
    const bare = reply((payload) => { payload.ddInfo = []; payload.tdInfo = []; });
    expect(parseEquator(bare, NUMBER).events).toHaveLength(4);
    expect(parseEquator(bare, NUMBER)).not.toHaveProperty('service_name');
    // The lookup matches more than the waybill number: a reply naming another waybill settles nothing.
    expect(() => parseEquator(equatorPayload(200, found), 'CD990101018')).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    const unnamed = reply((payload) => { payload.ddInfo = []; payload.data = payload.data.filter((row) => row.code !== 'receiving_orders'); });
    expect(() => parseEquator(unnamed, NUMBER)).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
  });

  it('reads the system\'s not-found answer as not found and anything else as a failure', async () => {
    expect(() => parseEquator(equatorPayload(200, missing), UNKNOWN)).toThrow(expect.objectContaining({ kind: 'not_found' }));
    expect(() => parseEquator({ code: 201, msg: '单号长度有问题，请确认' }, UNKNOWN)).toThrow(expect.objectContaining({ kind: 'schema' }));
    expect(() => parseEquator(reply((payload) => { payload.data[2]!.date = '03/01/2099'; }), NUMBER)).toThrow(expect.objectContaining({ kind: 'schema' }));
    expect(() => parseEquator(reply((payload) => { payload.data = {} as never; }), NUMBER)).toThrow(expect.objectContaining({ kind: 'schema' }));
    const undated = reply((payload) => { payload.data = [...payload.data.map((row) => ({ ...row, date: '' })), { code: 'x', msgCn: '订单号：CD990101017' }]; });
    expect(() => parseEquator(undated, NUMBER)).toThrow(expect.objectContaining({ name: 'NoHistoryError', kind: 'indeterminate' }));
    await expect(lookup(missing)).rejects.toMatchObject({ kind: 'not_found' });
    await expect(lookup(found, undefined, 'CD990101018')).rejects.toMatchObject({ kind: 'indeterminate' });
    await expect(lookup('{"code":201,"msg":"参数错误"}')).rejects.toMatchObject({ kind: 'schema' });
    await expect(lookup('<html><body>维护中</body></html>')).rejects.toMatchObject({ kind: 'schema' });
    await expect(lookup(missing, { status: 502 })).rejects.toMatchObject({ kind: 'transport' });
    await expect(lookup('<html><title>Just a moment...</title></html>', { status: 403 })).rejects.toMatchObject({ kind: 'challenge' });
    await expect(lookup('<script>location.href="https://dnspod.qcloud.com/static/webblock.html"</script>')).rejects.toMatchObject({ kind: 'challenge' });
    await expect(lookup('', { status: 429, headers: { 'retry-after': '7' } })).rejects.toMatchObject({ kind: 'rate_limited' });
  });

  it('accepts letters and digits with a digit only, without a request, and is never offered by detection', async () => {
    for (const number of ['CD12', 'CDABCDEF', `C${'1'.repeat(40)}`, 'CD990/101017', '']) {
      expect(() => normalizeEquatorNumber(number)).toThrow(expect.objectContaining({ kind: 'invalid_input' }));
    }
    const fetcher = vi.fn<typeof fetch>();
    await expect(new EquatorTracker({ fetcher }).fetch('CD1&type=1')).rejects.toMatchObject({ kind: 'invalid_input' });
    expect(fetcher).not.toHaveBeenCalled();
    expect(adapter({ fetcher, recorder: NOOP_RECORDER } as never)).toMatchObject({ id: 'equator-intl', steps: ['direct', 'retry'], recordsSteps: true });
    expect(detectCarrierMatch(NUMBER).candidates).not.toContain('equator-intl');
  });

  it('maps the row codes the page and the replies name', () => {
    expect(statusMap.stage('delivered', '')).toBe('delivered');
    expect(statusMap.stage('actual_atd', '')).toBe('in_transit');
    expect(statusMap.stage('arrival', '到港时间')).toBeUndefined();
  });
});
