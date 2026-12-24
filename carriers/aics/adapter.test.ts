import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { recognitionCandidates } from '../../core/catalog/recognition.js';
import { detectCarrierMatch } from '../../core/detection/index.js';
import { languageStageStatus } from '../../core/status/index.js';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { adapter } from './adapter.js';
import { AICS_FRANCHISE, AICS_SHIP, aicsService, normalizeAicsNumber, parseAics } from './parser.js';
import { aicsStage, statusMap } from './status.js';
import statuses from './statuses.json' with { type: 'json' };

// The synthetic shipment's number and the invented numbers the two services answered as unknown.
const NUMBER = 'AI99999925';
const UNKNOWN = 'AI99999917';
const FRANCHISE_UNKNOWN = '3099999917';
const read = (name: string) => readFileSync(new URL(`./fixtures/${name}.json`, import.meta.url), 'utf8');
const fixture = () => JSON.parse(read('forwarded'));
type Reply = ReturnType<typeof fixture>;
const changed = (edit: (data: Reply) => void) => { const data = fixture(); edit(data); return JSON.stringify(data); };
const response = (body: string, status = 200, headers: HeadersInit = { 'Content-Type': 'application/json; charset=utf-8' }) => new Response(body, { status, headers });
const carrier = (fetcher: typeof fetch, recorder = NOOP_RECORDER) => adapter({ fetcher, recorder, env: {}, trawl: null, browserExecutablePath: null, userAgent: 'SyntheticHost/1' });

describe('AICS Xpresion lookup', () => {
  it('asks the page’s reference lookup with its visitor login, once, with the supplied transport', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(response(read('forwarded')));
    const recorder = { ...NOOP_RECORDER, step: vi.fn() };
    const result = await carrier(fetcher, recorder).track({ number: 'ai 9999-9925' }, { budgetMs: 4000 });
    expect(result.events).toHaveLength(3);
    expect(fetcher).toHaveBeenCalledOnce();
    const [url, init] = fetcher.mock.calls[0]!;
    expect(url).toBe('https://ship.arihantcourier.com/api/v1/Tracking/Tracking');
    expect(JSON.parse(String(init!.body))).toEqual({ UserID: 'SFG123', password: 'SFG123', AWBNo: NUMBER, Type: 'R', ShowAllFields: 'Yes' });
    expect(init).toMatchObject({ method: 'POST', signal: expect.any(AbortSignal), headers: { 'Content-Type': 'application/json',
      Origin: 'https://aics.in', Referer: `https://aics.in/tracking/?tracking_number=${NUMBER}`, 'User-Agent': 'SyntheticHost/1' } });
    expect(recorder.step).toHaveBeenCalledWith(expect.objectContaining({ carrier: 'aics', step: 'direct', outcome: 'ok' }));
    expect(carrier(fetcher)).toMatchObject({ id: 'aics', recordsSteps: true, steps: ['direct'] });
  });

  it('asks the franchise service for a number that starts with 30, as the page does', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(response(read('not-found')));
    await expect(carrier(fetcher).track({ number: FRANCHISE_UNKNOWN })).rejects.toMatchObject({ kind: 'not_found' });
    const [url, init] = fetcher.mock.calls[0]!;
    expect(url).toBe('https://franchise.arihantcourier.com/api/v1/Tracking/Tracking');
    expect(JSON.parse(String(init!.body))).toEqual({ UserID: 'Arjun1', password: 'Arjun@1', AWBNo: FRANCHISE_UNKNOWN, Type: 'R', ShowAllFields: 'Yes' });
    expect(aicsService(' 30-999999 ')).toBe(AICS_FRANCHISE);
    expect(aicsService('03000000')).toBe(AICS_SHIP);
  });

  it('reads the scans newest first on wall clocks, the destination and the delivering partner', () => {
    const result = parseAics(read('forwarded'), NUMBER);
    expect(result).toMatchObject({ status: languageStageStatus('in_transit'), current_stage: 'in_transit', last_status_text: 'Synthetic arrival at destination',
      provider_code: 'AR', last_update: null, last_update_local: '2026-03-05T10:15:00', expected_delivery: null, destination_country: 'GB',
      delivery_carrier: 'ups', delivery_tracking_number: '1Z999AA10123456784', service_name: 'Synthetic Express' });
    expect(result.events!.map((event) => event.local_time)).toEqual(['2026-03-05T10:15:00', '2026-03-03T22:30:00', '2026-03-02T17:42:00']);
    for (const event of result.events!) expect(event.time).toBeUndefined();
    expect(JSON.stringify(result)).not.toMatch(/Synthetic mode/);
    expect(parseAics(changed((d) => { d.Response.Tracking[0].ServiceName = 4; }), NUMBER)).not.toHaveProperty('service_name');
  });

  it('binds the shipment to the number asked and rejects a malformed reply', () => {
    expect(() => parseAics(changed((d) => { d.Response.Tracking[0].AWBNo = UNKNOWN; }), NUMBER)).toThrowError(expect.objectContaining({ kind: 'indeterminate' }));
    for (const body of [changed((d) => { d.Response.Events[0].EventTime = '2400'; }), changed((d) => { d.Response.Events[0].Status = ''; }),
      changed((d) => { d.Response.Tracking = null; }), '[]']) {
      expect(() => parseAics(body, NUMBER)).toThrowError(expect.objectContaining({ kind: 'schema' }));
    }
    expect(() => parseAics(changed((d) => { d.Response.Events = []; }), NUMBER)).toThrowError(expect.objectContaining({
      name: 'NoHistoryError', reason: 'listed', deliveryCarrier: 'ups', deliveryTrackingNumber: '1Z999AA10123456784' }));
  });

  it('reads the service’s own missing-shipment reply as not found, and other refusals and pages as failures', async () => {
    expect(() => parseAics(read('not-found'), UNKNOWN)).toThrowError(expect.objectContaining({ kind: 'not_found' }));
    await expect(carrier(vi.fn<typeof fetch>().mockResolvedValue(response(read('not-found')))).track({ number: UNKNOWN }))
      .rejects.toMatchObject({ kind: 'not_found' });
    expect(() => parseAics(changed((d) => { d.Response.ErrorDisc = 'Invalid UserID or Password'; }), NUMBER))
      .toThrowError(expect.objectContaining({ kind: 'indeterminate' }));
    expect(() => parseAics('<!doctype html><title>AICS</title>', NUMBER)).toThrowError(expect.objectContaining({ kind: 'schema' }));
    expect(() => parseAics('<html><head><title>Just a moment...</title></head></html>', NUMBER)).toThrowError(expect.objectContaining({ kind: 'challenge' }));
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

  it('takes a number as printed and offers no number rule', () => {
    for (const raw of ['', 'AI123', 'AI/99999925', 'A'.repeat(31)]) expect(() => normalizeAicsNumber(raw), raw).toThrow();
    expect(normalizeAicsNumber('ai 99999925')).toBe(NUMBER);
    expect(AICS_SHIP.page(NUMBER)).toBe(`https://aics.in/tracking/?tracking_number=${NUMBER}`);
    expect(detectCarrierMatch(NUMBER).candidates ?? []).not.toContain('aics');
    expect(recognitionCandidates(NUMBER).map((candidate) => candidate.carrier)).not.toContain('aics');
  });

  it('stages the recorded wordings by the map and the rest by the shared rules', () => {
    for (const entry of statuses.entries) expect(statusMap.stage(null, entry.wording.toUpperCase())).toBe(entry.stage);
    expect(aicsStage('', 'Out for Delivery')).toMatchObject({ stage: 'out_for_delivery' });
    expect(aicsStage('', 'Synthetic step')).toBeNull();
  });
});
