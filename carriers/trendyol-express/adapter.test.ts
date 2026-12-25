import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { sameInstantIdentityPolicy } from '../../core/catalog/eventIdentity.js';
import { recognitionAskedCarriers } from '../../core/catalog/recognition.js';
import { detectCarrierMatch } from '../../core/detection/index.js';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { TrawlClient } from '../../core/transport/trawl.js';
import { createTracker } from '../../facade/index.js';
import { adapter, TrendyolTracker } from './adapter.js';
import { normalizeTrendyolNumber, parseTrendyol, trendyolLookupUrl } from './parser.js';
import { statusMap, trendyolStage } from './status.js';

const NUMBER = '7330123456789012';
const OTHER = '7330123456789013';
interface Scan { actionDate: unknown; description: unknown; type?: string; location?: string; xdockName?: string; company?: string; deliveredInfo?: string }
interface Reply { [field: string]: unknown; history: Scan[] }
const text = readFileSync(new URL('./fixtures/in-transit.json', import.meta.url), 'utf8');
/** The sample reply with some fields changed, and its newest scan too. */
const reply = (change: Record<string, unknown> = {}, newest: Partial<Scan> = {}): string => {
  const sample = JSON.parse(text) as Reply;
  return JSON.stringify({ ...sample, history: sample.history.map((scan, index) => index ? scan : { ...scan, ...newest }), ...change });
};
const read = (body: string, status = 200, number = NUMBER) => parseTrendyol(body, status, number);
const missing = JSON.stringify({ title: 'Not Found', status: 404, description: 'Cargo tracking not found', requestUri: '/api/track', errorDetails: null });
const environment = (html: string, change: Record<string, unknown> = {}) => {
  const fetcher = vi.fn<typeof fetch>().mockResolvedValue(Response.json({ url: trendyolLookupUrl(NUMBER), html, tier: 1, statusCode: 200, ...change }));
  const recorder = { ...NOOP_RECORDER, step: vi.fn(), lookup: vi.fn() };
  return { fetcher, recorder, env: {}, trawl: new TrawlClient('https://browser.test'), browserExecutablePath: null };
};

describe('Trendyol Express tracking lookup', () => {
  it('reads each scan at its instant, on Istanbul\'s clock', () => {
    const result = read(text);
    expect(result).toMatchObject({ status: 'in_transit', current_stage: 'in_transit', current_stage_source: 'carrier_map',
      last_update: '2026-04-12T09:30:12+03:00', timezone: 'Europe/Istanbul', expected_delivery: '2026-04-14',
      last_status_text: 'Gönderiniz Transfer Sürecinde', receiver_name: 'SAMPLE RECIPIENT', receiver_address: 'SAMPLE ADDRESS' });
    expect(result).not.toHaveProperty('signed_by');
    expect(result.events).toEqual([
      { time: '2026-04-12T09:30:12+03:00', description: 'Gönderi Yolda', provider_code: 'ON_JOURNEY_TO_TRANSFER_CENTER', stage: 'in_transit', stage_source: 'carrier_map' },
      { time: '2026-04-11T22:10:40+03:00', description: 'Transfer Merkezinde (SAMPLE FACILITY)', location: 'İstanbul', provider_code: 'AT_TRANSFER_CENTER', stage: 'in_transit', stage_source: 'carrier_map' },
      { time: '2026-04-11T15:45:05+03:00', description: 'Gönderi Alındı (SAMPLE BRANCH)', location: 'İstanbul', provider_code: 'ACCEPTED', stage: 'accepted', stage_source: 'carrier_map' },
    ]);
    // The order reference, the sender, the phones and the page's own token stay out.
    expect(JSON.stringify(result)).not.toMatch(/987654321|SENDER|PHONE|TOKEN/);
  });

  it('expects the estimated day until the parcel arrives, turns back, or misses its round', () => {
    const expected = (change: Record<string, unknown>, newest: Partial<Scan> = {}) => read(reply(change, newest)).expected_delivery;
    const on = (day: string) => ({ estimatedDeliveryDate: day });
    expect(expected(on('2026-04-12'))).toBe('2026-04-12');
    expect([expected(on('2026-04-11')), expected(on('2026-02-31')), expected(on('')), expected({ estimatedDeliveryDate: null })]).toEqual([null, null, null, null]);
    expect(expected({}, { description: 'Teslim Edildi', type: undefined })).toBeNull();
    expect(expected({ progress: { status: 'delivered' } })).toBeNull();
    expect(expected({}, { description: 'İade Süreci Başladı', type: 'RETURN_PROCESS_STARTED' })).toBeNull();
    const missed = { description: 'Tekrar uğrama yapılacak', type: undefined };
    expect([expected(on('2026-04-12'), missed), expected(on('2026-04-13'), missed)]).toEqual([null, '2026-04-13']);
    // For a parcel fetched at the branch it is the day it gets there, and a returned article has none.
    expect(expected({ isXDockDispatch: true })).toBeNull();
    expect(expected({ packageType: { type: 'EASY_RETURN' } })).toBeNull();
    expect(expected({ packageType: { type: 'PUDO' } })).toBe('2026-04-14');
  });

  it('names the recipient where the tracker\'s page does: a parcel on its way to one', () => {
    for (const change of [{ packageType: { type: 'EASY_RETURN' } }, { packageType: { type: 'DOLAP' }, packageAccepted: false }, { progress: { status: 'delivered' } }]) {
      expect(read(reply(change)), JSON.stringify(change)).not.toHaveProperty('receiver_name');
      expect(read(reply(change)), JSON.stringify(change)).not.toHaveProperty('receiver_address');
    }
    expect(read(reply({ packageType: { type: 'DOLAP' } }))).toMatchObject({ receiver_name: 'SAMPLE RECIPIENT' });
  });

  it('reads who took a delivered parcel from the acknowledgement on its delivery scan', () => {
    const result = read(reply({}, { description: 'Teslim Edildi', type: undefined, deliveredInfo: 'Teslim Alan: Jane Example' }));
    expect(result).toMatchObject({ current_stage: 'delivered', signed_by: 'Jane Example' });
    expect(result.events![0]).toMatchObject({ description: 'Teslim Edildi (Teslim Alan: Jane Example)', stage: 'delivered' });
    expect(statusMap.stage(null, 'teslim edildi (teslim alan: jane example)')).toBe('delivered');
  });

  it('words a scan\'s facility as the page does', () => {
    const words = (newest: Partial<Scan>) => read(reply({}, newest)).events![0]!.description;
    expect(words({ xdockName: 'Sample Esenyurt SC - KULLANILMAYACAK' })).toBe('Gönderi Yolda (Esenyurt SC)');
    expect(words({ xdockName: 'SAMPLE FACILITY', company: 'SAMPLE SELLER' })).toBe('Gönderi Yolda');
  });

  it('uses the existing Turkish stage map for delivery and returns', () => {
    expect(trendyolStage('Teslim Edildi')).toEqual({ stage: 'delivered', source: 'carrier_map' });
    expect(trendyolStage('İade Süreci Başladı')).toEqual({ stage: 'exception', source: 'carrier_map' });
    expect(trendyolStage('Depoya İade Edildi')).toEqual({ stage: 'returned', source: 'carrier_map' });
    expect(trendyolStage('Dağıtıcıda', 'ON_COURIER')).toEqual({ stage: 'out_for_delivery', source: 'carrier_map' });
  });

  it('retains unknown scan wordings without inventing a stage', () => {
    const result = read(reply({}, { description: 'Yeni hareket', type: 'SOMETHING_NEW' }));
    expect(result.events![0]).not.toHaveProperty('stage');
    expect(result.events![0]).toMatchObject({ description: 'Yeni hareket', provider_code: 'SOMETHING_NEW' });
  });

  it('rejects another shipment, whatever its order number', () => {
    expect(() => read(text, 200, OTHER)).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    expect(() => read(reply({ deliveryNumber: `${NUMBER}0` }))).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    expect(() => read(reply({ deliveryNumber: OTHER, orderNumber: NUMBER }))).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    expect(() => read(reply({ deliveryNumber: null }))).toThrow(expect.objectContaining({ kind: 'schema' }));
  });

  it('accepts not-found only in the lookup\'s own words', () => {
    expect(() => read(missing, 404)).toThrow(expect.objectContaining({ kind: 'not_found' }));
    expect(() => read(JSON.stringify({ title: 'Not Found', status: 404, description: 'No route' }), 404)).toThrow(expect.objectContaining({ kind: 'transport' }));
    expect(() => read(missing)).toThrow(expect.objectContaining({ kind: 'schema' }));
    expect(() => read('<h1>Not Found</h1>', 404)).toThrow(expect.objectContaining({ kind: 'schema' }));
  });

  it.each([null, 0, -1, '12.04.2026 09:30', '1775975412345', Number.MAX_VALUE])('rejects a malformed scan time: %s', actionDate => {
    expect(() => read(reply({}, { actionDate }))).toThrow(expect.objectContaining({ kind: 'schema' }));
  });

  it('keeps an HTTP 200 firewall page challenged', () => {
    expect(() => read('<title>Just a moment...</title>')).toThrow(expect.objectContaining({ kind: 'challenge' }));
  });

  it('rejects an empty, oversized or changed history', () => {
    for (const history of [[], null]) expect(() => read(reply({ history }))).toThrow(expect.objectContaining({ name: 'NoHistoryError' }));
    const scan = (JSON.parse(text) as Reply).history[0];
    for (const history of [{}, [null], Array(501).fill(scan)]) expect(() => read(reply({ history }))).toThrow(expect.objectContaining({ kind: 'schema' }));
    expect(() => read(reply({}, { description: ' ' }))).toThrow(expect.objectContaining({ kind: 'schema' }));
  });

  it('validates shipment numbers before asking', () => {
    expect(normalizeTrendyolNumber('7330 1234 5678 9012')).toBe(NUMBER);
    for (const wrong of ['SP123456789', '1234567890', NUMBER + '1', '']) {
      expect(() => normalizeTrendyolNumber(wrong)).toThrow(expect.objectContaining({ kind: 'invalid_input' }));
    }
  });

  it('uses the supplied service, transport and cancellation signal', async () => {
    const env = environment(text);
    const result = await adapter(env).track({ number: NUMBER });
    expect(result.events).toHaveLength(3);
    expect(env.fetcher).toHaveBeenCalledTimes(1);
    const [url, init] = env.fetcher.mock.calls[0]!;
    expect(String(url)).toBe('https://browser.test/scrape');
    expect(JSON.parse(String(init!.body))).toEqual({ url: trendyolLookupUrl(NUMBER), maxTier: 3, maxTimeout: expect.any(Number) });
    expect(init!.signal).toBeInstanceOf(AbortSignal);
    expect(env.recorder.lookup).toHaveBeenCalledWith(expect.objectContaining({ carrier: 'trendyol-express', finalStep: 'trawl', outcome: 'ok' }));
    expect(adapter(env).recognize).toBeUndefined();
  });

  it('routes explicit carrier selection to native history with universal providers disabled', async () => {
    const env = environment(text);
    await expect(createTracker({ providers: [], trawlUrl: 'https://browser.test', fetcher: env.fetcher })
      .track({ number: NUMBER, carrier: 'trendyol-express' })).resolves.toMatchObject({ source: 'trendyol-express', result: { current_stage: 'in_transit' } });
  });

  it('confirms a shipment by its dated scans, and a missing one as unknown', async () => {
    const env = environment(text);
    const made = adapter(env);
    await expect(made.recognizeWithBrowser!(NUMBER, { budgetMs: 40_000 })).resolves.toMatchObject({ known: true, result: { status: 'in_transit' } });
    env.fetcher.mockResolvedValueOnce(Response.json({ url: trendyolLookupUrl(NUMBER), html: missing, tier: 2, statusCode: 404 }));
    await expect(made.recognizeWithBrowser!(NUMBER, { budgetMs: 40_000 })).resolves.toEqual({ known: false, lastActivityAt: null });
    await expect(made.recognizeWithBrowser!('733012345678901')).resolves.toEqual({ known: false, lastActivityAt: null });
    expect(env.fetcher).toHaveBeenCalledTimes(2);
  });

  it('requires the service and preserves deadlines, refusals and redirects', async () => {
    await expect(new TrendyolTracker().fetch(NUMBER)).rejects.toMatchObject({ kind: 'challenge' });
    const env = environment(text);
    await expect(adapter(env).track({ number: NUMBER }, { budgetMs: 100 })).rejects.toMatchObject({ kind: 'budget' });
    expect(env.fetcher).not.toHaveBeenCalled();
    await expect(adapter(environment(text, { url: 'https://other.test/' })).track({ number: NUMBER })).rejects.toMatchObject({ kind: 'transport' });
    await expect(adapter(environment('', { statusCode: 403 })).track({ number: NUMBER })).rejects.toMatchObject({ kind: 'challenge' });
    await expect(adapter(environment('', { statusCode: 429 })).track({ number: NUMBER })).rejects.toMatchObject({ kind: 'rate_limited' });
  });

  it('takes over the row an earlier release stored to the minute', () => {
    const policy = sameInstantIdentityPolicy('trendyol-express', { supportsScanMatching: true })!;
    const incoming = { stage: 'in_transit', description: 'Gönderi Yolda', location: '', providerCode: 'ON_JOURNEY_TO_XDOCK' };
    expect(policy).toMatchObject({ matchWithinMinute: true, matchWallClock: true });
    expect(policy.matches!(incoming, { ...incoming, providerCode: '' })).toBe(true);
    expect(policy.matches!(incoming, { ...incoming, location: 'İstanbul' })).toBe(false);
  });
});

describe('Trendyol Express shipments in recognition', () => {
  it('asks Trendyol Express in the browser about sixteen digits from 101 or 733 looked up from Turkey only', () => {
    for (const number of [NUMBER, '1010123456789012']) {
      expect(detectCarrierMatch(number).candidates, number).toContain('trendyol-express');
      expect(recognitionAskedCarriers(number, { countryHint: 'TR', phase: 'browser' })[0], number).toBe('trendyol-express');
      expect(recognitionAskedCarriers(number, { countryHint: 'TR' }), number).not.toContain('trendyol-express');
      for (const hint of ['DE', null]) {
        expect(recognitionAskedCarriers(number, { countryHint: hint, phase: 'browser' }), `${number} ${hint}`).not.toContain('trendyol-express');
      }
    }
    expect(detectCarrierMatch(NUMBER).candidates?.[0]).toBe('trendyol-express');
    for (const near of ['7340123456789012', '1020123456789012', '733012345678901', '73301234567890123']) {
      expect(detectCarrierMatch(near).candidates ?? [], near).not.toContain('trendyol-express');
    }
  });
});
