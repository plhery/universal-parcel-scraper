import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { detectCarrierMatch } from '../../core/detection/index.js';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { adapter, E_SUDA_LOOKUP, eSudaPayload, ESudaTracker } from './adapter.js';
import { normalizeESudaNumber, parseESuda } from './parser.js';
import { statusMap, WAY_BACK_CODES } from './status.js';

// The guest lookup's own answer for an invented number, and an invented order in the layout the tracking page's
// script reads: no E-Suda number is public.
const NUMBER = 'ES990101017';
const UNKNOWN = 'ES2099000000017';
const found = readFileSync(new URL('./fixtures/found-synthetic.json', import.meta.url), 'utf8');
const missing = readFileSync(new URL('./fixtures/not-found.json', import.meta.url), 'utf8');
const response = (body: string, init: ResponseInit = {}) => new Response(body,
  { status: 200, headers: { 'content-type': 'application/json;charset=UTF-8' }, ...init });
const lookup = (body: string, init?: ResponseInit, number = UNKNOWN) =>
  new ESudaTracker({ fetcher: vi.fn<typeof fetch>().mockResolvedValue(response(body, init)) }).fetch(number, { budgetMs: 5000 });
type Entry = Record<string, unknown> & { podList: Record<string, unknown>[] };
const reply = (change: (entry: Entry) => void) => {
  const payload = JSON.parse(found) as { data: Entry[] };
  change(payload.data[0]!);
  return payload;
};

describe('E-Suda tracking lookup', () => {
  it('posts the whole number for the company to the guest lookup through the supplied transport', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(response(found));
    const recorder = { ...NOOP_RECORDER, step: vi.fn(), lookup: vi.fn() };
    const result = await new ESudaTracker({ fetcher, recorder, userAgent: 'SyntheticHost/1.0' }).fetch(' es-9901 01017 ', { budgetMs: 5000 });
    expect(result.events).toHaveLength(5);
    expect(fetcher).toHaveBeenCalledOnce();
    const [url, init] = fetcher.mock.calls[0]!;
    expect(String(url)).toBe(E_SUDA_LOOKUP);
    expect(init).toMatchObject({ method: 'POST', redirect: 'manual', signal: expect.any(AbortSignal), headers: { 'User-Agent': 'SyntheticHost/1.0' } });
    expect(JSON.parse(String(init!.body))).toEqual({ company: 80100, language: 'zh-CN', trackNoList: [NUMBER] });
    expect(recorder.step).toHaveBeenCalledWith(expect.objectContaining({ carrier: 'e-suda', step: 'direct', outcome: 'ok' }));
  });

  it('reads the rows newest first as instants, without planned times, and the stage from the latest code', () => {
    const result = parseESuda(eSudaPayload(200, found), NUMBER);
    expect(result).toMatchObject({ status: 'in_transit', current_stage: 'customs', current_stage_source: 'carrier_map', provider_code: 'OL',
      last_status_text: '目的地海关清关中', last_update: '2099-01-08T07:30:00Z', expected_delivery: null, destination_country: 'US' });
    expect(result.events!.map((event) => [event.time, event.provider_code, event.description, event.location, event.stage])).toEqual([
      ['2099-01-08T07:30:00Z', 'OL', '目的地海关清关中', 'LOS ANGELES', 'customs'],
      ['2099-01-05T14:10:00Z', 'DA', '出货', '深圳', 'in_transit'],
      ['2099-01-03T08:05:00Z', 'PU', '收货', '深圳', 'accepted'],
      ['2099-01-02T03:00:00Z', 'NEW1', 'Shipment information received', undefined, 'registered'],
      ['2099-01-01T01:12:40Z', 'XD', '下单', undefined, 'registered'],
    ]);
    const delivered = reply((entry) => { entry.lastPodStatusCode = 'OK'; });
    expect(parseESuda(delivered, NUMBER)).toMatchObject({ status: 'delivered', current_stage: 'delivered', provider_code: 'OK' });
    for (const destCode of ['', 'LAX', null]) {
      expect(parseESuda(reply((entry) => { Object.assign(entry, { destCode }); }), NUMBER), String(destCode)).not.toHaveProperty('destination_country');
    }
    // Without a latest code the newest staged row leads.
    const uncoded = reply((entry) => { entry.lastPodStatusCode = ''; });
    expect(parseESuda(uncoded, NUMBER)).toMatchObject({ current_stage: 'customs' });
    // Nor does a planned step's code, the flight expected, stand for the parcel.
    expect(parseESuda(reply((entry) => { entry.lastPodStatusCode = 'YJHB'; }), NUMBER)).toMatchObject({ current_stage: 'customs' });
  });

  it('reads the tracker\'s answer for an unknown number as not found and anything else as a failure', async () => {
    expect(() => parseESuda(eSudaPayload(200, missing), UNKNOWN)).toThrow(expect.objectContaining({ kind: 'not_found' }));
    // The entry must name the number asked.
    expect(() => parseESuda(eSudaPayload(200, found), 'ES990101018')).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    for (const code of WAY_BACK_CODES) {
      const back = parseESuda(reply((entry) => { entry.lastPodStatusCode = code; Object.assign(entry.podList[1]!, { podStatusCode: code }); }), NUMBER);
      expect(back.current_stage, code).toBe('exception');
      expect(back.events!.filter((event) => event.return_state === 'under_way').map((event) => event.provider_code)).toEqual([code]);
    }
    expect(() => parseESuda(reply((entry) => { entry.msg = '单号格式错误'; }), NUMBER)).toThrow(expect.objectContaining({ kind: 'schema' }));
    expect(() => parseESuda({ code: '500', msg: '系统繁忙' }, UNKNOWN)).toThrow(expect.objectContaining({ kind: 'schema' }));
    expect(() => parseESuda(reply((entry) => { entry.podList[1]!.podDatetime = '2099-01-08 07:30'; }), NUMBER))
      .toThrow(expect.objectContaining({ kind: 'schema' }));
    expect(() => parseESuda(reply((entry) => { entry.podList = {} as never; }), NUMBER)).toThrow(expect.objectContaining({ kind: 'schema' }));
    expect(() => parseESuda(reply((entry) => { entry.podList = []; }), NUMBER))
      .toThrow(expect.objectContaining({ name: 'NoHistoryError', kind: 'indeterminate' }));
    await expect(lookup(missing)).rejects.toMatchObject({ kind: 'not_found' });
    await expect(lookup('<html><body>maintenance</body></html>')).rejects.toMatchObject({ kind: 'schema' });
    await expect(lookup(missing, { status: 502 })).rejects.toMatchObject({ kind: 'transport' });
    await expect(lookup('<html><title>Just a moment...</title></html>', { status: 403 })).rejects.toMatchObject({ kind: 'challenge' });
    await expect(lookup('', { status: 429, headers: { 'retry-after': '7' } })).rejects.toMatchObject({ kind: 'rate_limited' });
  });

  it('accepts 5 to 40 letters and digits with a digit only, without a request, and is never offered by detection', async () => {
    for (const number of ['ES12', 'ESABCDEF', `E${'1'.repeat(40)}`, 'ES990/101017', '']) {
      expect(() => normalizeESudaNumber(number)).toThrow(expect.objectContaining({ kind: 'invalid_input' }));
    }
    const fetcher = vi.fn<typeof fetch>();
    await expect(new ESudaTracker({ fetcher }).fetch('ES1,ES2')).rejects.toMatchObject({ kind: 'invalid_input' });
    expect(fetcher).not.toHaveBeenCalled();
    expect(adapter({ fetcher, recorder: NOOP_RECORDER } as never)).toMatchObject({ id: 'e-suda', steps: ['direct', 'retry'], recordsSteps: true });
    expect(detectCarrierMatch(NUMBER).candidates).not.toContain('e-suda');
  });

  it('maps the codes of the company\'s status list', () => {
    expect(statusMap.stage('OK', '')).toBe('delivered');
    expect(statusMap.stage('DDDQ', '')).toBe('ready_for_pickup');
    expect(statusMap.stage('PSSB', '')).toBe('failed_attempt');
    expect(statusMap.stage('YJS', '')).toBeUndefined();
  });
});
