import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { adapter, redExpressLookupUrl } from './adapter.js';
import { normalizeRedExpressNumber, parseRedExpress } from './parser.js';

// The synthetic waybill follows the tracking window's layout; no Red Express number is public.
const NUMBER = 'RE000001';

type Reply = { result: Record<string, unknown> };
const fixture = (name: string) => JSON.parse(readFileSync(new URL(`./fixtures/${name}.json`, import.meta.url), 'utf8')) as Reply;
const waybill = (changes: Record<string, unknown> = {}) => ({ result: { ...fixture('waybill').result, ...changes } });
const json = (body: unknown, init: ResponseInit = {}) => new Response(JSON.stringify(body), { ...init, headers: { 'Content-Type': 'application/json' } });
const carrier = (fetcher: typeof fetch) => adapter({ fetcher, recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });

describe('Red Express numbers', () => {
  it('takes letters, digits and hyphens', () => {
    expect(normalizeRedExpressNumber(` ${NUMBER.toLowerCase()} `)).toBe(NUMBER);
    for (const other of ['', 'R01', 'ABCDEFGH', 'RE0!01', 'X'.repeat(41) + '1']) {
      expect(() => normalizeRedExpressNumber(other), other).toThrow('4 to 40 letters, digits and hyphens');
    }
  });
});

describe('Red Express tracking adapter', () => {
  it('asks the window’s lookup with the number in invoice', async () => {
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async () => json(fixture('waybill')));
    await expect(carrier(fetcher).track({ number: NUMBER.toLowerCase() })).resolves.toMatchObject({ last_status_text: 'В пути', summary_only: true });
    expect(fetcher).toHaveBeenCalledTimes(1);
    const [url, init] = fetcher.mock.calls[0]!;
    expect(String(url)).toBe(redExpressLookupUrl(NUMBER));
    expect(String(url)).toBe(`https://www.expresscargo.cloud/api/users/get_invoice?invoice=${NUMBER}`);
    expect(init).toMatchObject({ redirect: 'manual', signal: expect.any(AbortSignal) });
    expect(carrier(fetcher)).toMatchObject({ id: 'red-express', recordsSteps: true, steps: ['direct', 'retry'] });
  });

  it('reads a null result as not found', async () => {
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async () => json(fixture('not-found')));
    await expect(carrier(fetcher).track({ number: NUMBER })).rejects.toMatchObject({ kind: 'not_found' });
    expect(() => parseRedExpress({ result: [] }, NUMBER)).toThrow(expect.objectContaining({ kind: 'not_found' }));
  });

  it('keeps refusals, checks, error pages and redirects apart from a missing waybill', async () => {
    const answer = async (response: () => Response) => carrier(vi.fn<typeof fetch>().mockImplementation(async () => response()))
      .track({ number: NUMBER }, { budgetMs: 2000 }).catch((error: unknown) => error);
    expect(await answer(() => json({}, { status: 429 }))).toMatchObject({ kind: 'rate_limited' });
    expect(await answer(() => new Response('<html><title>Just a moment...</title></html>', { status: 403, headers: { 'Content-Type': 'text/html' } })))
      .toMatchObject({ kind: 'challenge' });
    expect(await answer(() => json({ message: 'Server Error' }, { status: 500 }))).not.toMatchObject({ kind: 'not_found' });
    expect(await answer(() => new Response(null, { status: 302, headers: { Location: '/' } }))).toMatchObject({ kind: 'transport' });
    expect(await answer(() => new Response('<html></html>', { headers: { 'Content-Type': 'text/html' } }))).toMatchObject({ kind: 'schema' });
  });
});

describe('Red Express replies', () => {
  it('reads the window’s layout: the status, the place it is handed out and the estimate', () => {
    // No Red Express wording has been seen, and the shared rules do not read this one.
    expect(parseRedExpress(fixture('waybill'), NUMBER)).toEqual({
      status: 'unknown', last_status_text: 'В пути',
      last_update: null, expected_delivery: '2026-12-05', pickup_point: 'Москва, ул. Примерная, 1', summary_only: true, events: [],
    });
    expect(JSON.stringify(parseRedExpress(fixture('waybill'), NUMBER))).not.toMatch(/\+996|R-000|Казахстан/);
  });

  it('stages a status the shared rules read, and leaves an estimate that is not a day', () => {
    expect(parseRedExpress(waybill({ time: '5-7 дней', status: 'Delivered', adress: null }), NUMBER))
      .toMatchObject({ status: 'delivered', current_stage: 'delivered', expected_delivery: null, last_status_text: 'Delivered' });
    expect(parseRedExpress(waybill({ time: '2026-12-05' }), NUMBER)).toMatchObject({ expected_delivery: '2026-12-05' });
    expect(parseRedExpress(waybill({ time: '31.02.2026' }), NUMBER)).toMatchObject({ expected_delivery: null });
  });

  it('answers only for the waybill asked', () => {
    expect(() => parseRedExpress(waybill({ number_id: 'RE000002' }), NUMBER)).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    expect(parseRedExpress({ result: [waybill({ number_id: 'RE000002' }).result, waybill().result] }, NUMBER)).toMatchObject({ last_status_text: 'В пути' });
  });

  it('refuses a changed reply', () => {
    for (const reply of [null, {}, { result: 'x' }, { result: [1] }, waybill({ status: '' }), waybill({ status: null })]) {
      expect(() => parseRedExpress(reply, NUMBER), JSON.stringify(reply)?.slice(0, 80)).toThrow(expect.objectContaining({ kind: 'schema' }));
    }
  });
});
