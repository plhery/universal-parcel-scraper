import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { recognitionCandidates } from '../../core/catalog/recognition.js';
import { detectCarrierMatch } from '../../core/detection/index.js';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { adapter } from './adapter.js';
import { KHUBANI_AIR_PACK, normalizeKhubaniNumber, parseKhubani } from './parser.js';
import { khubaniStage, statusMap } from './status.js';
import statuses from './statuses.json' with { type: 'json' };

// The synthetic shipment's number and the invented number the service answered as unknown.
const NUMBER = 'KA99999925';
const UNKNOWN = 'KA99999917';
const read = (name: string) => readFileSync(new URL(`./fixtures/${name}.json`, import.meta.url), 'utf8');
const fixture = () => JSON.parse(read('delivered'));
type Reply = ReturnType<typeof fixture>;
const changed = (edit: (data: Reply) => void) => { const data = fixture(); edit(data); return JSON.stringify(data); };
const response = (body: string, status = 200, headers: HeadersInit = { 'Content-Type': 'application/json; charset=utf-8' }) => new Response(body, { status, headers });
const carrier = (fetcher: typeof fetch, recorder = NOOP_RECORDER) => adapter({ fetcher, recorder, env: {}, trawl: null, browserExecutablePath: null, userAgent: 'SyntheticHost/1' });

describe('Khubani Air Pack Xpresion lookup', () => {
  it('posts the air waybill with the page’s visitor login, once, with the supplied transport', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(response(read('delivered')));
    const recorder = { ...NOOP_RECORDER, step: vi.fn() };
    const result = await carrier(fetcher, recorder).track({ number: 'ka 9999-9925' }, { budgetMs: 4000 });
    expect(result.events).toHaveLength(3);
    expect(fetcher).toHaveBeenCalledOnce();
    const [url, init] = fetcher.mock.calls[0]!;
    expect(url).toBe('https://xpresion.khubaniairpack.com/api/v1/Tracking/Tracking');
    expect(JSON.parse(String(init!.body))).toEqual({ UserID: 'test1', Password: 'test@123', AWBNo: NUMBER, Type: 'A', RequiredUrl: 'yes' });
    expect(init).toMatchObject({ method: 'POST', signal: expect.any(AbortSignal), headers: { 'Content-Type': 'application/json',
      Origin: 'https://www.khubaniairpack.com', Referer: `https://www.khubaniairpack.com/tracking.html?awbno=${NUMBER}`, 'User-Agent': 'SyntheticHost/1' } });
    expect(recorder.step).toHaveBeenCalledWith(expect.objectContaining({ carrier: 'khubani-air-pack', step: 'direct', outcome: 'ok' }));
  });

  it('reads the synthetic delivery’s scans newest first on wall clocks', () => {
    const result = parseKhubani(read('delivered'), NUMBER);
    expect(result).toMatchObject({ status: 'delivered', current_stage: 'delivered', last_status_text: 'DELIVERED',
      provider_code: 'DL', last_update: null, last_update_local: '2026-03-05T13:10:00', expected_delivery: null });
    expect(result.events!.map((event) => event.local_time)).toEqual(['2026-03-05T13:10:00', '2026-03-04T09:05:00', '2026-03-02T17:42:00']);
    expect(result.events!.at(-1)).toEqual({ local_time: '2026-03-02T17:42:00', location: 'JAIPUR', description: 'SHIPMENT RECEIVED',
      stage: 'accepted', stage_source: 'carrier_map' });
    // A domestic shipment names a city, not a country, and no forwarding number.
    expect(result.destination_country).toBeUndefined();
    expect(result.delivery_tracking_number).toBeUndefined();
    for (const event of result.events!) expect(event.time).toBeUndefined();
  });

  it('hands on the page’s delivery air waybill', () => {
    const result = parseKhubani(changed((d) => { Object.assign(d.Response.Tracking[0], { VendorAWBNo1: 'ABCD12345', VendorLinkURL: 'https://example.com/track?awb=0' }); }), NUMBER);
    expect(result).toMatchObject({ delivery_tracking_number: 'ABCD12345' });
    expect(result.delivery_carrier).toBeUndefined();
  });

  it('binds the shipment to the number asked and rejects a malformed reply', () => {
    expect(() => parseKhubani(changed((d) => { d.Response.Tracking[0].AWBNo = UNKNOWN; }), NUMBER)).toThrowError(expect.objectContaining({ kind: 'indeterminate' }));
    for (const body of [changed((d) => { d.Response.Events[0].EventDate = '31/02/2026'; }), changed((d) => { d.Response.Events[0].Status = ''; }),
      changed((d) => { d.Response.Tracking = null; }), '[]']) {
      expect(() => parseKhubani(body, NUMBER)).toThrowError(expect.objectContaining({ kind: 'schema' }));
    }
    expect(() => parseKhubani(changed((d) => { d.Response.Events = []; }), NUMBER)).toThrowError(expect.objectContaining({ name: 'NoHistoryError' }));
  });

  it('reads the service’s own missing-shipment reply as not found, and other refusals and pages as failures', async () => {
    expect(() => parseKhubani(read('not-found'), UNKNOWN)).toThrowError(expect.objectContaining({ kind: 'not_found' }));
    await expect(carrier(vi.fn<typeof fetch>().mockResolvedValue(response(read('not-found')))).track({ number: UNKNOWN }))
      .rejects.toMatchObject({ kind: 'not_found' });
    expect(() => parseKhubani(changed((d) => { d.Response.ErrorDisc = 'Invalid UserID or Password'; }), NUMBER))
      .toThrowError(expect.objectContaining({ kind: 'indeterminate' }));
    expect(() => parseKhubani('<!doctype html><title>KAP</title>', NUMBER)).toThrowError(expect.objectContaining({ kind: 'schema' }));
    expect(() => parseKhubani('<html><head><title>Just a moment...</title></head></html>', NUMBER)).toThrowError(expect.objectContaining({ kind: 'challenge' }));
  });

  it.each([[403, 'challenge'], [429, 'rate_limited'], [500, 'indeterminate'], [404, 'transport']] as const)('preserves HTTP %i without another request', async (status, kind) => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(response('', status, { 'retry-after': '60' }));
    await expect(carrier(fetcher).track({ number: NUMBER })).rejects.toMatchObject({ kind, ...(status === 429 ? { retryAfterMs: 60_000 } : {}) });
    expect(fetcher).toHaveBeenCalledOnce();
  });

  it('honors cancellation before I/O', async () => {
    const before = new AbortController(); before.abort(); const never = vi.fn<typeof fetch>();
    await expect(carrier(never).track({ number: NUMBER }, { signal: before.signal })).rejects.toThrow();
    expect(never).not.toHaveBeenCalled();
  });

  it('takes an air waybill as printed and offers no number rule', () => {
    for (const raw of ['', 'KA123', 'KA/99999925', 'A'.repeat(31)]) expect(() => normalizeKhubaniNumber(raw), raw).toThrow();
    expect(normalizeKhubaniNumber('ka 99999925')).toBe(NUMBER);
    expect(KHUBANI_AIR_PACK.page(NUMBER)).toBe(`https://www.khubaniairpack.com/tracking.html?awbno=${NUMBER}`);
    expect(detectCarrierMatch(NUMBER).candidates ?? []).not.toContain('khubani-air-pack');
    expect(recognitionCandidates(NUMBER).map((candidate) => candidate.carrier)).not.toContain('khubani-air-pack');
  });

  it('stages the recorded wording by the map and the rest by the shared rules', () => {
    for (const entry of statuses.entries) expect(statusMap.stage(null, entry.wording.toLowerCase())).toBe(entry.stage);
    expect(khubaniStage('', 'Out for Delivery')).toMatchObject({ stage: 'out_for_delivery' });
    expect(khubaniStage('', 'Synthetic step')).toBeNull();
  });
});
