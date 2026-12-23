import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { hasDirectHandoffAdapter } from '../../core/catalog/handoff.js';
import { recognitionAskedCarriers, recognitionCandidates } from '../../core/catalog/recognition.js';
import { detectCarrierMatch } from '../../core/detection/index.js';
import { NOOP_RECORDER, type StepRecord } from '../../core/telemetry/index.js';
import { adapter, XcargoTracker } from './adapter.js';
import { MAX_BYTES, xcargoUrl } from './parser.js';

const NUMBER = '9000000000000017';
const body = () => readFileSync(new URL('./fixtures/delivered.json', import.meta.url), 'utf8');
const absent = () => readFileSync(new URL('./fixtures/unknown.json', import.meta.url), 'utf8');
const json = (value = body(), status = 200, headers: Record<string, string> = {}) =>
  new Response(value, { status, headers: { 'Content-Type': 'application/json', ...headers } });

describe('X-Cargo guest adapter', () => {
  it('asks the tracking page’s own route for the whole reference, without a credential', async () => {
    const read = vi.fn<typeof fetch>().mockResolvedValueOnce(json());
    const result = await new XcargoTracker({ fetcher: read, userAgent: 'Configured Agent' }).fetch('9000 0000 0000 0017');
    expect(result.current_stage).toBe('delivered'); expect(read).toHaveBeenCalledTimes(1);
    const [url, init] = read.mock.calls[0]!;
    expect(String(url)).toBe(`https://api.bigsmart.mx/api/web-tracking/${NUMBER}?language=es`);
    expect(init?.redirect).toBe('manual'); expect(init?.body).toBeUndefined(); expect(init?.signal).toBeInstanceOf(AbortSignal);
    const headers = new Headers(init?.headers);
    expect(headers.get('User-Agent')).toBe('Configured Agent'); expect(headers.get('Origin')).toBe('https://x-cargo.co');
    expect(headers.has('Authorization')).toBe(false);
  });

  it('returns definite absence only for the exact missing-record 404', async () => {
    const missing = vi.fn<typeof fetch>().mockResolvedValueOnce(json(absent(), 404));
    await expect(new XcargoTracker({ fetcher: missing }).fetch(NUMBER)).rejects.toMatchObject({ kind: 'not_found' });
    const moved = vi.fn<typeof fetch>().mockResolvedValueOnce(json('{"message":"Not Found"}', 404));
    await expect(new XcargoTracker({ fetcher: moved }).fetch(NUMBER)).rejects.toMatchObject({ kind: 'indeterminate' });
    expect(moved).toHaveBeenCalledTimes(1);
  });

  it('does not turn a malformed 404 into a missing parcel', async () => {
    for (const value of ['null', '"missing"', '42', '[]']) {
      const read = vi.fn<typeof fetch>().mockResolvedValueOnce(json(value, 404));
      await expect(new XcargoTracker({ fetcher: read }).fetch(NUMBER)).rejects.toMatchObject({ kind: 'schema' });
      expect(read).toHaveBeenCalledTimes(1);
    }
  });

  it('asks recognition first for sixteen digits from Colombia and never for other lookups', () => {
    expect(recognitionAskedCarriers(NUMBER, { countryHint: 'CO' })[0]).toBe('xcargo');
    for (const countryHint of ['FR', 'CA', undefined]) {
      expect(recognitionCandidates(NUMBER, { countryHint }).map(({ carrier }) => carrier)).not.toContain('xcargo');
    }
    expect(detectCarrierMatch(NUMBER).candidates).toContain('xcargo');
  });

  it('recognizes a Fontylink record, and neither a missing one nor another client\'s', async () => {
    const known = vi.fn<typeof fetch>().mockResolvedValueOnce(json());
    await expect(new XcargoTracker({ fetcher: known }).recognize(NUMBER)).resolves.toMatchObject({ known: true });
    const missing = vi.fn<typeof fetch>().mockResolvedValueOnce(json(absent(), 404));
    await expect(new XcargoTracker({ fetcher: missing }).recognize(NUMBER)).resolves.toEqual({ known: false });
    const other = JSON.parse(body()); other.primary_client_name = 'OTHER_PLATFORM_CLIENT';
    const foreign = vi.fn<typeof fetch>().mockResolvedValueOnce(json(JSON.stringify(other)));
    await expect(new XcargoTracker({ fetcher: foreign }).recognize(NUMBER)).resolves.toEqual({ known: false });
    const blocked = vi.fn<typeof fetch>().mockResolvedValueOnce(json('', 403));
    await expect(new XcargoTracker({ fetcher: blocked }).recognize(NUMBER)).rejects.toMatchObject({ kind: 'challenge' });
    const shape = vi.fn<typeof fetch>();
    await expect(new XcargoTracker({ fetcher: shape }).recognize('CO123456789CO')).resolves.toEqual({ known: false });
    expect(shape).not.toHaveBeenCalled();
  });

  it('rejects unsupported named handoffs before HTTP', async () => {
    const read = vi.fn<typeof fetch>();
    const a = adapter({ fetcher: read, recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });
    expect(a.steps).toEqual(['direct', 'retry']); expect(a.recordsSteps).toBe(true); expect(a.recognize).toBeTypeOf('function');
    expect(hasDirectHandoffAdapter('xcargo', NUMBER)).toBe(true);
    for (const number of ['123456789012345', '12345678901234567', 'CO123456789CO']) {
      expect(hasDirectHandoffAdapter('xcargo', number)).toBe(false);
      await expect(a.track({ number })).rejects.toMatchObject({ kind: 'invalid_input' });
    }
    expect(read).not.toHaveBeenCalled();
  });

  it('does not retry verification, rate limits, redirects, broken JSON or another response identity', async () => {
    const badRoute = json(); Object.defineProperty(badRoute, 'url', { value: 'https://api.bigsmart.mx/api/web-tracking/other' });
    for (const [response, kind] of [
      [json('{"error":"No autenticado.","message":"No autenticado."}', 401), 'challenge'], [json('', 403), 'challenge'], [json('', 428), 'challenge'],
      [json('', 200, { 'cf-mitigated': 'challenge' }), 'challenge'], [new Response('<title>Just a moment</title>'), 'challenge'],
      [json('{}', 429, { 'Retry-After': '90' }), 'rate_limited'], [json('', 302, { Location: '/login' }), 'transport'],
      [json('malformed'), 'schema'], [json('<html/>', 200, { 'Content-Type': 'text/html' }), 'schema'], [badRoute, 'schema'],
    ] as const) {
      const read = vi.fn<typeof fetch>().mockResolvedValueOnce(response);
      await expect(new XcargoTracker({ fetcher: read }).fetch(NUMBER)).rejects.toMatchObject({ kind });
      expect(read).toHaveBeenCalledTimes(1);
    }
  });

  it('retains error kinds/retry windows without reference or response diagnostics', async () => {
    const read = vi.fn<typeof fetch>().mockResolvedValueOnce(json('SYNTHETIC_PRIVATE_BODY', 429, { 'Retry-After': '90' }));
    try { await new XcargoTracker({ fetcher: read }).fetch(NUMBER); throw new Error('Expected rejection'); }
    catch (error) {
      expect(error).toMatchObject({ kind: 'rate_limited', retryAfterMs: 90000 });
      expect(JSON.stringify(error)).not.toMatch(/SYNTHETIC|9000000000000017|https?:/i);
    }
  });

  it('asks again only after a network failure and records both steps', async () => {
    const read = vi.fn<typeof fetch>().mockRejectedValueOnce(new TypeError('SYNTHETIC_NETWORK_DETAIL')).mockResolvedValueOnce(json());
    const steps: StepRecord[] = [];
    await expect(new XcargoTracker({ fetcher: read, recorder: { step: s => { steps.push(s); }, lookup() {} } }).fetch(NUMBER, { budgetMs: 1000 }))
      .resolves.toMatchObject({ current_stage: 'delivered' });
    expect(read.mock.calls.map(([url]) => String(url))).toEqual([xcargoUrl(NUMBER), xcargoUrl(NUMBER)]);
    expect(steps.map(s => s.step)).toEqual(['direct', 'retry']); expect(steps[0]?.errorType).toBe('UpstreamNetworkError');
  });

  it('gives no result after caller cancellation and bounds the returned body', async () => {
    const controller = new AbortController();
    const read = vi.fn<typeof fetch>().mockImplementation(async () => { controller.abort(new Error('caller stopped')); return json(); });
    await expect(new XcargoTracker({ fetcher: read }).fetch(NUMBER, { signal: controller.signal })).rejects.toThrow('caller stopped');
    expect(read).toHaveBeenCalledTimes(1);
    const big = vi.fn<typeof fetch>().mockResolvedValue(new Response('', { headers: { 'Content-Length': String(MAX_BYTES + 1) } }));
    await expect(new XcargoTracker({ fetcher: big }).fetch(NUMBER)).rejects.toMatchObject({ kind: 'indeterminate', reason: 'response_too_large' });
    expect(big).toHaveBeenCalledTimes(1);
  });
});
