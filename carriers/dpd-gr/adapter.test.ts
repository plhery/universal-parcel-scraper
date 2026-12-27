import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { statusMapAnswer } from '../../core/catalog/statusMaps.js';
import { detectCarrierMatch } from '../../core/detection/index.js';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import type { TrawlClient, TrawlScrapeResponse } from '../../core/transport/trawl.js';
import { parseDpdRoReply } from '../dpd-ro/parser.js';
import { adapter, DPD_GR_ENDPOINT, dpdGrPageRequest } from './adapter.js';
import { parseDpdGrReply } from './parser.js';

// A made-up waybill, the one in the synthetic fixture.
const WAYBILL = '64071529386';
const OTHER = '64071529394';
const text = (name: string) => readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8');

const page = (captures: Partial<TrawlScrapeResponse['capturedResponses'][number]>[], extra: Partial<TrawlScrapeResponse> = {}): TrawlScrapeResponse => ({
  url: '', html: '', cookies: [], userAgent: null, tier: 2, statusCode: 200, raw: {}, ...extra,
  capturedResponses: captures.map(capture => ({ url: dpdGrPageRequest(WAYBILL), status: 200, headers: {}, body: text('delivered.json'),
    truncated: false, base64Encoded: false, error: null, ...capture })),
});
const browser = (answer: TrawlScrapeResponse) => {
  const scrape = vi.fn<TrawlClient['scrape']>().mockResolvedValue(answer);
  const fetcher = vi.fn<typeof fetch>();
  const trawl = { scrape } as unknown as TrawlClient;
  return { scrape, fetcher, instance: adapter({ fetcher, recorder: NOOP_RECORDER, env: {}, trawl, browserExecutablePath: null }) };
};

describe('DPD Greece through MyDPD\'s tracker page', () => {
  it('opens the tracker page for the whole waybill and reads the page\'s own reply with DPD Romania\'s reader', async () => {
    const { scrape, fetcher, instance } = browser(page([{}]));
    expect(instance).toMatchObject({ id: 'dpd-gr', steps: ['trawl'], recordsSteps: true });
    expect(instance.recognize).toBeUndefined();
    const result = await instance.track({ number: ' 6407 1529 386 ' });
    expect(result).toMatchObject({ status: 'delivered', current_stage: 'delivered', current_stage_source: 'carrier_map',
      last_update: '2026-11-24T12:03:49+02:00', delivered_at: '2026-11-24T12:03:49+02:00', signed_by: 'XX**********' });
    expect(result.events!.map(event => [event.provider_code, event.stage ?? null, event.location ?? null])).toEqual([
      ['-14', 'delivered', 'SAMPLE TOWN, GREECE'],
      ['12', 'out_for_delivery', 'SAMPLE TOWN, GREECE'],
      ['11', 'in_transit', 'SAMPLE TOWN, GREECE'],
      ['1', 'in_transit', 'SAMPLE TOWN, GREECE'],
      ['148', 'registered', null],
    ]);
    expect(JSON.stringify(result)).not.toContain('SYNTHETIC-POD-TOKEN');
    expect(fetcher).not.toHaveBeenCalled();
    expect(scrape).toHaveBeenCalledTimes(1);
    const [request, options] = scrape.mock.calls[0]!;
    expect(request).toMatchObject({ url: `https://mydpd.dpd.gr/pub/tracking/${WAYBILL}?language=en`, skipHttp: true, maxTier: 3,
      captureResponses: [DPD_GR_ENDPOINT] });
    expect(options).toMatchObject({ requireSolved: false, signal: expect.any(AbortSignal) });
    expect(dpdGrPageRequest(WAYBILL)).toBe(`${DPD_GR_ENDPOINT}?id=${WAYBILL}&language=en&mobile=N`);
  });

  it('reads the not-found page as not found and keeps refusals, empty answers, other waybills and partial replies apart', async () => {
    for (const [answer, kind] of [
      [page([{ status: 404, body: text('not-found.html') }]), 'not_found'],
      [page([{ status: 404, body: JSON.stringify({ message: 'Shipment data is no longer available', reason: 'shipment-data-no-longer-available' }) }]), 'indeterminate'],
      [page([{ status: 404, body: '<html>Not Found</html>' }]), 'transport'],
      [page([{ status: 404, body: null, error: 'body was not read' }]), 'transport'],
      [page([{ status: 200, body: null, error: 'body was not read' }]), 'transport'],
      [page([{ status: 406, body: '[{"type":"error","context":"turnstile-failure"}]' }]), 'challenge'],
      [page([{ status: 403, body: null }]), 'challenge'],
      [page([{ status: 429, body: null, headers: { 'retry-after': '60' } }]), 'rate_limited'],
      [page([{ status: 400, body: null }]), 'transport'],
      [page([{ body: '{}' }]), 'challenge'],
      [page([{ body: '<html><title>Just a moment...</title></html>' }]), 'challenge'],
      [page([{ body: '<html><title>MyDPD</title></html>' }]), 'schema'],
      [page([]), 'challenge'],
      [page([{ url: dpdGrPageRequest(OTHER) }]), 'challenge'],
      [page([{ url: `${DPD_GR_ENDPOINT}?id=${WAYBILL}&language=en` }]), 'challenge'],
      [page([{ body: text('delivered.json').replace(WAYBILL, OTHER) }]), 'schema'],
      [page([{}], { tier: 1 }), 'transport'],
    ] as const) {
      await expect(browser(answer).instance.track({ number: WAYBILL })).rejects.toMatchObject({ kind });
    }
  });

  it('leaves the page unopened when the budget cannot give the service the time its Turnstile check takes', async () => {
    const { scrape, instance } = browser(page([{}]));
    await expect(instance.track({ number: WAYBILL }, { budgetMs: 20_000 })).rejects.toMatchObject({ kind: 'budget' });
    expect(scrape).not.toHaveBeenCalled();
    await expect(instance.track({ number: WAYBILL }, { budgetMs: 26_000 })).resolves.toMatchObject({ current_stage: 'delivered' });
    expect(scrape.mock.calls[0]![0].maxTimeout).toBeGreaterThanOrEqual(10_000);
  });

  it('refuses other shapes, a host without the browser service and pre-aborted lookups without a request', async () => {
    const { scrape, instance } = browser(page([{}]));
    for (const number of ['6407152938', '640715293860', '00000000000000', 'GR64071529386']) {
      await expect(instance.track({ number })).rejects.toMatchObject({ kind: 'invalid_input' });
    }
    await expect(instance.track({ number: WAYBILL }, { signal: AbortSignal.abort(new Error('cancelled')) })).rejects.toThrow('cancelled');
    expect(scrape).not.toHaveBeenCalled();
    const without = adapter({ recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });
    await expect(without.track({ number: WAYBILL })).rejects.toMatchObject({ kind: 'challenge' });
  });
});

describe('DPD Greece replies and numbers', () => {
  it('names DPD Greece in its errors and reads the same reply DPD Romania\'s reader reads', () => {
    expect(() => parseDpdGrReply(200, JSON.stringify({ error: 'Sample message' }), WAYBILL))
      .toThrow('DPD Greece returned a reply without its scans (an object with 1 field: error)');
    const greek = parseDpdGrReply(200, `\uFEFF${text('delivered.json')}`, WAYBILL);
    const romanian = parseDpdRoReply(200, text('delivered.json').replaceAll(WAYBILL, '84071529386'), '84071529386');
    expect(greek).toEqual(romanian);
  });

  it('claims no shape, since its waybills share the Speedy group\'s, and stages MyDPD\'s codes as DPD Romania does', () => {
    expect(detectCarrierMatch(WAYBILL).candidates ?? []).not.toContain('dpd-gr');
    expect(statusMapAnswer({ carrier: 'dpd-gr', providerCode: '-14', description: 'Delivered' })).toEqual({ kind: 'mapped', stage: 'delivered' });
    expect(statusMapAnswer({ carrier: 'dpd-gr', providerCode: '175', description: 'Predict' })).toMatchObject({ kind: 'intentional_gap' });
  });
});
