import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { recognitionAskedCarriers } from '../../core/catalog/recognition.js';
import { detectCarrierMatch } from '../../core/detection/index.js';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { TrawlClient } from '../../core/transport/trawl.js';
import { createTracker } from '../../facade/index.js';
import { adapter, TrendyolTracker } from './adapter.js';
import { normalizeTrendyolNumber, parseTrendyol, trendyolTrackingUrl } from './parser.js';
import { statusMap, trendyolStage } from './status.js';

const NUMBER = '7330123456789012';
const OTHER = '7330123456789013';
const page = readFileSync(new URL('./fixtures/in-transit.html', import.meta.url), 'utf8');
const missing = (number = NUMBER) => `<section class="not-found-wrapper"><h1>Sonuç Bulunamadı</h1><p><b>${number}</b> numaralı bir gönderi bulamadık!</p></section>`;
const environment = (html: string, change: Record<string, unknown> = {}) => {
  const fetcher = vi.fn<typeof fetch>().mockResolvedValue(Response.json({ url: trendyolTrackingUrl(NUMBER), html, tier: 3, statusCode: 200, ...change }));
  const recorder = { ...NOOP_RECORDER, step: vi.fn(), lookup: vi.fn() };
  return { fetcher, recorder, env: {}, trawl: new TrawlClient('https://browser.test'), browserExecutablePath: null };
};

describe('Trendyol Express public browser adapter', () => {
  it('reads all collapsed history and ignores the duplicate summary and future rail', () => {
    const result = parseTrendyol(page, NUMBER);
    expect(result).toMatchObject({ status: 'in_transit', current_stage: 'in_transit', current_stage_source: 'carrier_map',
      last_update: null, last_update_local: '2026-04-12T09:30:00', timezone: 'Europe/Istanbul', expected_delivery: null,
      receiver_name: 'SAMPLE RECIPIENT', receiver_address: 'SAMPLE ADDRESS' });
    expect(result).not.toHaveProperty('signed_by');
    expect(result.events).toEqual([
      { local_time: '2026-04-12T09:30:00', description: 'Gönderi Yolda', stage: 'in_transit', stage_source: 'carrier_map' },
      { local_time: '2026-04-11T22:10:00', description: 'Transfer Merkezinde (SAMPLE FACILITY)', location: 'İstanbul', stage: 'in_transit', stage_source: 'carrier_map' },
      { local_time: '2026-04-11T15:45:00', description: 'Gönderi Alındı (SAMPLE SIGNATURE)', stage: 'accepted', stage_source: 'carrier_map' },
    ]);
    expect(JSON.stringify(result)).not.toContain('987654321');
  });

  it('reads the progress card’s estimated day, in the year nearest the newest scan, until the parcel arrives', () => {
    const estimated = (day: string, html = page) => html.replace('Sürecinde</span>',
      `Sürecinde</span><section><span>Tahmini Teslim Tarihi:</span><span> ${day}</span></section>`);
    const expected = (html: string) => parseTrendyol(html, NUMBER).expected_delivery;
    expect(expected(estimated('14 Nisan Salı'))).toBe('2026-04-14');
    expect(expected(estimated('2 Ocak Cumartesi', page.replaceAll('.04.2026', '.12.2026').replaceAll('12.12.2026', '30.12.2026')))).toBe('2027-01-02');
    expect(expected(estimated('29 ARALIK Salı', page.replaceAll('.04.2026', '.01.2027')))).toBeNull();
    expect(expected(estimated('Yakında'))).toBeNull();
    expect(expected(estimated('31 Nisan Cuma'))).toBeNull();
    expect(expected(estimated('14 Nisan Salı', page.replaceAll('Gönderi Yolda', 'Teslim Edildi')))).toBeNull();
    // A parcel on its way back has none, and a missed round leaves only a later day.
    expect(expected(estimated('14 Nisan Salı', page.replaceAll('Transfer Merkezinde', 'İade Süreci Başladı')))).toBeNull();
    const missed = page.replaceAll('Gönderi Yolda', 'Tekrar uğrama yapılacak');
    expect([expected(estimated('12 Nisan Pazar', missed)), expected(estimated('13 Nisan Pazartesi', missed))]).toEqual([null, '2026-04-13']);
    // The depot's scan of the same evening doesn't bring the missed day back, and a day behind the newest scan has passed.
    const held = page.replaceAll('Transfer Merkezinde', 'Tekrar uğrama yapılacak').replaceAll('11.04.2026', '12.04.2026').replaceAll('09:30', '23:30');
    expect([expected(estimated('12 Nisan Pazar', held)), expected(estimated('13 Nisan Pazartesi', held))]).toEqual([null, '2026-04-13']);
    expect(expected(estimated('11 Nisan Cumartesi'))).toBeNull();
  });

  it('reads who took a delivered parcel from the acknowledgement on its delivery scan', () => {
    const delivered = page.replaceAll('Gönderi Yolda', 'Teslim Edildi').replace('</time></span></div>',
      '</time></span><span id="history-list-item-delivered-info">Teslim Alan: Jane Example</span></div>');
    const result = parseTrendyol(delivered, NUMBER);
    expect(result).toMatchObject({ current_stage: 'delivered', signed_by: 'Jane Example' });
    expect(result.events![0]).toMatchObject({ description: 'Teslim Edildi (Teslim Alan: Jane Example)', stage: 'delivered' });
    expect(statusMap.stage(null, 'teslim edildi (teslim alan: jane example)')).toBe('delivered');
  });

  it('uses the existing Turkish stage map for delivery and returns', () => {
    expect(trendyolStage('Teslim Edildi')).toEqual({ stage: 'delivered', source: 'carrier_map' });
    expect(trendyolStage('İade Süreci Başladı')).toEqual({ stage: 'exception', source: 'carrier_map' });
    expect(trendyolStage('Depoya İade Edildi')).toEqual({ stage: 'returned', source: 'carrier_map' });
    expect(parseTrendyol(page.replaceAll('Gönderi Yolda', 'Teslim Edildi'), NUMBER)).toMatchObject({ current_stage: 'delivered' });
  });

  it('retains unknown scan wordings without inventing a stage', () => {
    const result = parseTrendyol(page.replaceAll('Gönderi Yolda', 'Yeni hareket'), NUMBER);
    expect(result.events![0]).not.toHaveProperty('stage');
    expect(result.events![0]!.description).toBe('Yeni hareket');
  });

  it('rejects a different whole shipment number or an ambiguous identity', () => {
    expect(() => parseTrendyol(page, OTHER)).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    expect(() => parseTrendyol(page.replace(NUMBER, `${NUMBER}0`), NUMBER)).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    expect(() => parseTrendyol(page + `<div id="delivery-number-list-item-value">${NUMBER}</div>`, NUMBER)).toThrow(expect.objectContaining({ kind: 'schema' }));
    expect(() => parseTrendyol(page.replace('987654321', NUMBER).replace(`id="delivery-number-list-item-value">${NUMBER}`, `id="delivery-number-list-item-value">${OTHER}`), NUMBER))
      .toThrow(expect.objectContaining({ kind: 'indeterminate' }));
  });

  it('accepts not-found only when the notice quotes the exact shipment and has no history', () => {
    expect(() => parseTrendyol(missing(), NUMBER)).toThrow(expect.objectContaining({ kind: 'not_found' }));
    expect(() => parseTrendyol(missing(OTHER), NUMBER)).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    expect(() => parseTrendyol(missing(''), NUMBER)).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    expect(() => parseTrendyol(page + missing(), NUMBER)).toThrow(expect.objectContaining({ kind: 'schema' }));
    expect(() => parseTrendyol('<div id="root"></div>', NUMBER)).toThrow(expect.objectContaining({ kind: 'schema' }));
    expect(() => parseTrendyol('<div id="root"><div class="preloader"></div></div>', NUMBER)).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
  });

  it.each(['31.02.2026 09:30', '12.04.2026 24:30', '12.04.2026', 'unknown'])('rejects a malformed scan clock: %s', stamp => {
    expect(() => parseTrendyol(page.replaceAll('12.04.2026 09:30', stamp), NUMBER)).toThrow(expect.objectContaining({ kind: 'schema' }));
  });

  it('reads a scan clock printed without leading zeros', () => {
    expect(parseTrendyol(page.replaceAll('12.04.2026 09:30', '12.4.2026 9:30'), NUMBER)).toMatchObject({ last_update_local: '2026-04-12T09:30:00' });
  });

  it('keeps an HTTP 200 firewall page challenged', () => {
    expect(() => parseTrendyol('<title>Just a moment...</title>', NUMBER)).toThrow(expect.objectContaining({ kind: 'challenge' }));
  });

  it('rejects an empty or oversized history', () => {
    expect(() => parseTrendyol(`<div id="delivery-number-list-item-value">${NUMBER}</div>`, NUMBER)).toThrow(expect.objectContaining({ name: 'NoHistoryError' }));
    expect(() => parseTrendyol(page + '<div id="history-list-item"></div>'.repeat(501), NUMBER)).toThrow(expect.objectContaining({ kind: 'schema' }));
  });

  it('validates shipment numbers before requesting a browser', () => {
    expect(normalizeTrendyolNumber('7330 1234 5678 9012')).toBe(NUMBER);
    for (const wrong of ['SP123456789', '1234567890', NUMBER + '1', '']) {
      expect(() => normalizeTrendyolNumber(wrong)).toThrow(expect.objectContaining({ kind: 'invalid_input' }));
    }
  });

  it('uses the supplied service, transport and cancellation signal', async () => {
    const env = environment(page);
    const result = await adapter(env).track({ number: NUMBER });
    expect(result.events).toHaveLength(3);
    expect(env.fetcher).toHaveBeenCalledTimes(1);
    const [url, init] = env.fetcher.mock.calls[0]!;
    expect(String(url)).toBe('https://browser.test/scrape');
    expect(JSON.parse(String(init!.body))).toMatchObject({ url: trendyolTrackingUrl(NUMBER), skipHttp: true, maxTier: 3,
      contentWaitForSelector: '#delivery-state, section.not-found-wrapper' });
    expect(init!.signal).toBeInstanceOf(AbortSignal);
    expect(env.recorder.lookup).toHaveBeenCalledWith(expect.objectContaining({ carrier: 'trendyol-express', finalStep: 'trawl', outcome: 'ok' }));
    expect(adapter(env).recognize).toBeUndefined();
  });

  it('routes explicit carrier selection to native history with universal providers disabled', async () => {
    const env = environment(page);
    await expect(createTracker({ providers: [], trawlUrl: 'https://browser.test', fetcher: env.fetcher })
      .track({ number: NUMBER, carrier: 'trendyol-express' })).resolves.toMatchObject({ source: 'trendyol-express', result: { current_stage: 'in_transit' } });
  });

  it('confirms a shipment in the browser by its dated scans, and a missing one as unknown', async () => {
    const env = environment(page);
    const made = adapter(env);
    await expect(made.recognizeWithBrowser!(NUMBER, { budgetMs: 40_000 })).resolves.toMatchObject({ known: true, result: { status: 'in_transit' } });
    env.fetcher.mockResolvedValueOnce(Response.json({ url: trendyolTrackingUrl(NUMBER), html: missing(), tier: 3, statusCode: 200 }));
    await expect(made.recognizeWithBrowser!(NUMBER, { budgetMs: 40_000 })).resolves.toEqual({ known: false, lastActivityAt: null });
    await expect(made.recognizeWithBrowser!('733012345678901')).resolves.toEqual({ known: false, lastActivityAt: null });
    expect(env.fetcher).toHaveBeenCalledTimes(2);
  });

  it('requires the service and preserves deadlines and redirects', async () => {
    await expect(new TrendyolTracker().fetch(NUMBER)).rejects.toMatchObject({ kind: 'challenge' });
    const env = environment(page);
    await expect(adapter(env).track({ number: NUMBER }, { budgetMs: 100 })).rejects.toMatchObject({ kind: 'budget' });
    expect(env.fetcher).not.toHaveBeenCalled();
    await expect(adapter(environment(page, { url: 'https://other.test/' })).track({ number: NUMBER })).rejects.toMatchObject({ kind: 'transport' });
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
    for (const near of ['7340123456789012', '1020123456789012', '733012345678901', '73301234567890123']) {
      expect(detectCarrierMatch(near).candidates ?? [], near).not.toContain('trendyol-express');
    }
  });
});
