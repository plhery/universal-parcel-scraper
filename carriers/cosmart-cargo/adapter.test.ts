import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { detectCarrierMatch } from '../../core/detection/index.js';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { adapter, COSMART_LOOKUP, cosmartPayload, CosmartTracker } from './adapter.js';
import { normalizeCosmartNumber, parseCosmart } from './parser.js';

// The lookup's own answer for an invented number, and an invented job in the layout the tracking page's script
// reads: no Cosmart number is public.
const NUMBER = 'HZ990101017';
const UNKNOWN = 'HZ2099000000017';
const found = readFileSync(new URL('./fixtures/found-synthetic.json', import.meta.url), 'utf8');
const missing = readFileSync(new URL('./fixtures/not-found.json', import.meta.url), 'utf8');
const response = (body: string, init: ResponseInit = {}) => new Response(body,
  { status: 200, headers: { 'content-type': 'application/json' }, ...init });
const lookup = (body: string, init?: ResponseInit, number = UNKNOWN) =>
  new CosmartTracker({ fetcher: vi.fn<typeof fetch>().mockResolvedValue(response(body, init)) }).fetch(number, { budgetMs: 5000 });
type Job = Record<string, unknown> & { bizTraceVos: Record<string, unknown>[] };
const reply = (change: (job: Job) => void) => {
  const payload = JSON.parse(found) as { result: Job[] };
  change(payload.result[0]!);
  return payload;
};

describe('Cosmart Cargo tracking lookup', () => {
  it('posts the whole number under Cosmart\'s tenant through the supplied transport', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(response(found));
    const recorder = { ...NOOP_RECORDER, step: vi.fn(), lookup: vi.fn() };
    const result = await new CosmartTracker({ fetcher, recorder, userAgent: 'SyntheticHost/1.0' }).fetch(' hz9901 01017 ', { budgetMs: 5000 });
    expect(result.events).toHaveLength(4);
    expect(fetcher).toHaveBeenCalledOnce();
    const [url, init] = fetcher.mock.calls[0]!;
    expect(String(url)).toBe(COSMART_LOOKUP);
    expect(init).toMatchObject({ method: 'POST', redirect: 'manual', signal: expect.any(AbortSignal), headers: { 'User-Agent': 'SyntheticHost/1.0' } });
    expect(JSON.parse(String(init!.body))).toEqual({ tenantCode: 'HZT', conditionNos: [NUMBER] });
    expect(recorder.step).toHaveBeenCalledWith(expect.objectContaining({ carrier: 'cosmart-cargo', step: 'direct', outcome: 'ok' }));
  });

  it('reads the rows and rail stops newest first on their wall clocks', () => {
    const result = parseCosmart(cosmartPayload(200, found), NUMBER);
    expect(result).toMatchObject({ status: 'delivered', current_stage: 'delivered', last_status_text: '已签收 Delivered: POD uploaded',
      last_update: null, last_update_local: '2099-01-20T15:30:00', expected_delivery: null });
    expect(result.events!.map((event) => [event.local_time, event.description, event.location])).toEqual([
      ['2099-01-20T15:30:00', '已签收 Delivered: POD uploaded', 'Ontario, CA, 91761, United States'],
      ['2099-01-06T08:00:00', 'Departed Yantian', undefined],
      ['2099-01-05T22:10:00', '已开船', undefined],
      ['2099-01-03', '已入仓 Received at warehouse', 'Shenzhen, China'],
    ]);
    // Any of the job's number fields names it.
    expect(parseCosmart(cosmartPayload(200, found), 'FBA99010101').events).toHaveLength(4);
    expect(parseCosmart(cosmartPayload(200, found), 'ref-990101').events).toHaveLength(4);
  });

  it('reads an empty result as not found and anything else as a failure', async () => {
    expect(() => parseCosmart(cosmartPayload(200, missing), UNKNOWN)).toThrow(expect.objectContaining({ kind: 'not_found' }));
    // A job matched by part of the number is not read.
    expect(() => parseCosmart(cosmartPayload(200, found), 'HZ9901010')).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    expect(() => parseCosmart({ success: false, code: 500, result: null }, UNKNOWN)).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    expect(() => parseCosmart({ code: 200, result: [] }, UNKNOWN)).toThrow(expect.objectContaining({ kind: 'schema' }));
    expect(() => parseCosmart(reply((job) => { job.bizTraceVos[0]!.traceTime = '20/01/2099 15:30'; }), NUMBER))
      .toThrow(expect.objectContaining({ kind: 'schema' }));
    expect(() => parseCosmart(reply((job) => { job.bizTraceVos = {} as never; }), NUMBER)).toThrow(expect.objectContaining({ kind: 'schema' }));
    expect(() => parseCosmart(reply((job) => { job.bizTraceVos = []; job.railTraceVos = []; }), NUMBER))
      .toThrow(expect.objectContaining({ name: 'NoHistoryError', kind: 'indeterminate' }));
    await expect(lookup(missing)).rejects.toMatchObject({ kind: 'not_found' });
    await expect(lookup('<html><body>maintenance</body></html>')).rejects.toMatchObject({ kind: 'schema' });
    await expect(lookup(missing, { status: 502 })).rejects.toMatchObject({ kind: 'transport' });
    await expect(lookup('<html><title>Just a moment...</title></html>', { status: 403 })).rejects.toMatchObject({ kind: 'challenge' });
    await expect(lookup('', { status: 429, headers: { 'retry-after': '7' } })).rejects.toMatchObject({ kind: 'rate_limited' });
  });

  it('accepts 5 to 40 letters, digits and hyphens with a digit only, without a request, and is never offered by detection', async () => {
    for (const number of ['HZ12', 'HZABCDEF', `H${'1'.repeat(40)}`, 'HZ990/101017', '']) {
      expect(() => normalizeCosmartNumber(number)).toThrow(expect.objectContaining({ kind: 'invalid_input' }));
    }
    const fetcher = vi.fn<typeof fetch>();
    await expect(new CosmartTracker({ fetcher }).fetch('HZ1,HZ2')).rejects.toMatchObject({ kind: 'invalid_input' });
    expect(fetcher).not.toHaveBeenCalled();
    expect(adapter({ fetcher, recorder: NOOP_RECORDER } as never)).toMatchObject({ id: 'cosmart-cargo', steps: ['direct', 'retry'], recordsSteps: true });
    expect(detectCarrierMatch(NUMBER).candidates).not.toContain('cosmart-cargo');
  });
});
