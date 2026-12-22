import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { recognitionAskedCarriers } from '../../core/catalog/recognition.js';
import { statusMapAnswer } from '../../core/catalog/statusMaps.js';
import { detectCarrierMatch } from '../../core/detection/index.js';
import { normalizeCarrierResult } from '../../core/result/index.js';
import { normalizeStatusWording } from '../../core/status/statusMap.js';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { createTracker } from '../../facade/index.js';
import { adapter, PalletwaysTracker, palletwaysStatusUrl } from './adapter.js';
import { parsePalletways } from './parser.js';
import { palletwaysMappedStage, palletwaysStage, statusMap } from './status.js';
import statuses from './statuses.json' with { type: 'json' };

const DELIVERED = '90000000001';
const IN_TRANSIT = '90000000002';
const fixture = (name: string) => readFileSync(new URL(`./fixtures/${name}.html`, import.meta.url), 'utf8');
const page = (body: string, init: ResponseInit = {}) => new Response(body,
  { ...init, headers: { 'Content-Type': 'text/html; charset=UTF-8', ...init.headers } });
const carrier = (fetcher: typeof fetch) => adapter({ fetcher, recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });

describe('Palletways HTTP adapter', () => {
  it('asks the tracking page once, as its search form does, and records the step', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(page(fixture('delivered')));
    const recorder = { ...NOOP_RECORDER, step: vi.fn(), lookup: vi.fn() };
    await expect(new PalletwaysTracker({ fetcher, recorder, userAgent: 'SyntheticHost/1.0' }).fetch(' 9000 0000 001 ', { budgetMs: 1000.5 }))
      .resolves.toMatchObject({ status: 'delivered' });
    expect(fetcher).toHaveBeenCalledTimes(1);
    const [url, init] = fetcher.mock.calls[0]!;
    expect(String(url)).toBe(`https://track2.palletways.com/index.php?dc_syscon=${DELIVERED}`);
    expect(init).toMatchObject({ method: 'GET', redirect: 'manual', signal: expect.any(AbortSignal), headers: { 'User-Agent': 'SyntheticHost/1.0' } });
    expect(init?.body).toBeUndefined();
    expect(recorder.step).toHaveBeenCalledWith(expect.objectContaining({ carrier: 'palletways', step: 'direct', outcome: 'ok' }));
    expect(recorder.lookup).toHaveBeenCalledTimes(1);
  });

  it('reads a delivered job’s journey at the offsets the page states, with the consignment’s weight and without the shipper’s reference', () => {
    const result = parsePalletways(fixture('delivered'), DELIVERED);
    expect(result).toMatchObject({ status: 'delivered', current_stage: 'delivered', current_stage_source: 'carrier_map',
      last_status_text: 'Delivered', last_update: '2026-03-14T15:42:10Z', delivered_at: '2026-03-14T15:42:10Z', weight_kg: 1500 });
    expect(result.summary_only).toBeUndefined();
    expect(result.events?.map((event) => [event.description, event.location, event.stage])).toEqual([
      ['Delivered', undefined, 'delivered'],
      ['Driver arrived', undefined, 'out_for_delivery'],
      ['Out for delivery', undefined, 'out_for_delivery'],
      ['Delivery booked in', undefined, 'in_transit'],
      ['Arrived at the delivering depot', 'Example Haulage Ltd', 'in_transit'],
      ['Left the hub', 'Central', 'in_transit'],
      ['Arrived at the hub', 'Central', 'in_transit'],
      ['At the collection depot', 'Example Pallets Ltd', 'accepted'],
      ['Collected', undefined, 'accepted'],
      ['Driver arrived to collect', undefined, 'registered'],
    ]);
    expect(JSON.stringify(result)).not.toMatch(/SYN-REF/);
    // A scan in summer time keeps its stated offset.
    const summer = parsePalletways(fixture('delivered').replace('2026-03-14T15:42:10+00:00', '2026-06-14T15:42:10+01:00'), DELIVERED);
    expect(summer).toMatchObject({ delivered_at: '2026-06-14T15:42:10+01:00' });
    expect(normalizeCarrierResult(result)).toMatchObject({ status: 'delivered', weight_kg: 1500 });
  });

  it('reads an open job at its delivering depot, without the booked day the page words relatively', () => {
    const result = parsePalletways(fixture('in-transit'), IN_TRANSIT);
    expect(result).toMatchObject({ status: 'in_transit', current_stage: 'in_transit', current_stage_source: 'carrier_map',
      last_status_text: 'At the delivering depot', last_update: '2026-03-18T14:27:03Z', weight_kg: 320.5 });
    expect(result.expected_delivery).toBeUndefined();
    expect(result.delivered_at).toBeUndefined();
    expect(result.events).toHaveLength(7);
    expect(parsePalletways(fixture('in-transit').replace('· 320.5 kg', '· kg'), IN_TRANSIT).weight_kg).toBeUndefined();
  });

  it('stages a third-party job as a delivery, its collection only booked until the driver has it', () => {
    const collection = ['Collection accepted', 'Collection requested'].map((title, index) => `<li class="timeline__item"><div class="timeline__body">
      <span class="timeline__title">${title}</span></div><time class="timeline__time" datetime="2026-03-1${1 - index}T09:00:00+00:00">11/03/2026</time></li>`);
    const result = parsePalletways(fixture('delivered').replace('<span>Delivery</span>', '<span>Third Party</span>')
      .replace(/(<ol class="timeline">[\s\S]*?)(<\/ol>)/, `$1${collection.join('')}$2`), DELIVERED);
    expect(result).toMatchObject({ status: 'delivered', current_stage: 'delivered', delivered_at: '2026-03-14T15:42:10Z' });
    expect(result.events?.slice(-4).map((event) => [event.description, event.stage])).toEqual([
      ['Collected', 'accepted'], ['Driver arrived to collect', 'registered'],
      ['Collection accepted', 'registered'], ['Collection requested', 'registered'],
    ]);
  });

  it('stages another status by its newest scan or the wording rules, and leaves other kinds of job without a stage', () => {
    const titled = (title: string, job = 'Delivery') => parsePalletways(fixture('in-transit')
      .replace('>At the delivering depot<', `>${title}<`).replace('<span>Delivery</span>', `<span>${job}</span>`), IN_TRANSIT);
    expect(titled('Delivered successfully')).toMatchObject({ status: 'delivered', current_stage_source: expect.stringMatching(/^wording:/) });
    expect(titled('Synthetic status')).toMatchObject({ status: 'in_transit', current_stage: 'in_transit', last_status_text: 'Synthetic status' });
    const collection = titled('Delivered', 'Collection');
    expect(collection).toMatchObject({ status: 'unknown', last_status_text: 'Delivered' });
    expect(collection.current_stage).toBeUndefined();
    expect(collection.events?.every((event) => event.stage === undefined)).toBe(true);
  });

  it('binds the page to the whole tracking ID and keeps another or several consignments inconclusive', () => {
    expect(() => parsePalletways(fixture('delivered'), '90000000009')).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    const card = /<section class="card status[\s\S]*?<\/section>/.exec(fixture('delivered'))![0];
    const several = fixture('delivered').replace(card, `${card}${card.replace(DELIVERED, '90000000003')}`);
    expect(() => parsePalletways(several, DELIVERED)).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
  });

  it('reads the tracker’s notice as not found and keeps refusals and changed pages apart', () => {
    expect(() => parsePalletways(fixture('not-found'), DELIVERED)).toThrow(expect.objectContaining({ kind: 'not_found' }));
    expect(() => parsePalletways(fixture('not-found').replace('Consignment not found', 'Service unavailable'), DELIVERED))
      .toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    for (const changed of [
      fixture('delivered').replace(/<strong>90000000001<\/strong>/, '<strong></strong>'),
      fixture('delivered').replace('<h1 class="status__title">Delivered</h1>', '<h1 class="status__title"></h1>'),
      fixture('delivered').replace('<span>Delivery</span>', ''),
      fixture('delivered').replace('datetime="2026-03-14T08:05:40+00:00"', 'datetime="2026-03-14T08:05:40"'),
      fixture('delivered').replace('<span class="timeline__title">Collected</span>', '<span class="timeline__title"></span>'),
      '<html><body>Consignment Tracking</body></html>',
      '',
    ]) {
      expect(() => parsePalletways(changed, DELIVERED)).toThrow(expect.objectContaining({ kind: 'schema' }));
    }
  });

  it.each([
    ['the not-found notice', page(fixture('not-found')), 'not_found'],
    ['a challenge page', page('<html><title>Just a moment...</title></html>'), 'challenge'],
    ['HTTP 403', page('<html>Forbidden</html>', { status: 403 }), 'challenge'],
    ['HTTP 429', page('', { status: 429, headers: { 'Retry-After': '60' } }), 'rate_limited'],
    ['a server error', page('<html>Error</html>', { status: 500 }), 'indeterminate'],
    ['maintenance', page('<html>Down</html>', { status: 503 }), 'maintenance'],
    ['a missing page', page('<html>Not Found</html>', { status: 404 }), 'transport'],
    ['a redirect', page('', { status: 302, headers: { Location: 'https://track2.palletways.com/' } }), 'transport'],
    ['another page', page('<html><body>Consignment Tracking</body></html>'), 'schema'],
  ] as const)('keeps %s apart from a found consignment', async (_name, response, kind) => {
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async () => response.clone());
    await expect(carrier(fetcher).track({ number: DELIVERED })).rejects.toMatchObject({ kind });
  });

  it('rejects anything but eleven digits and pre-aborted lookups without a request', async () => {
    const fetcher = vi.fn<typeof fetch>();
    for (const number of ['9000000000', '900000000012', '9000000000A', 'PW900000000', '9'.repeat(65)]) {
      await expect(carrier(fetcher).track({ number })).rejects.toMatchObject({ kind: 'invalid_input' });
    }
    await expect(carrier(fetcher).track({ number: DELIVERED }, { signal: AbortSignal.abort(new Error('cancelled')) })).rejects.toThrow('cancelled');
    expect(fetcher).not.toHaveBeenCalled();
    await expect(carrier(fetcher).recognize!('9000000000')).resolves.toEqual({ known: false });
    expect(fetcher).not.toHaveBeenCalled();
  });

  it('recognizes a consignment the page knows, and the notice for one it does not', async () => {
    const answering = (body: string) => carrier(vi.fn<typeof fetch>().mockImplementation(async () => page(body)));
    await expect(answering(fixture('delivered')).recognize!(DELIVERED)).resolves.toMatchObject({ known: true });
    await expect(answering(fixture('not-found')).recognize!(DELIVERED)).resolves.toEqual({ known: false });
    await expect(answering('<html><body>Consignment Tracking</body></html>').recognize!(DELIVERED)).rejects.toMatchObject({ kind: 'schema' });
  });

  it('is suggested first for the range its IDs count through, and last outside the countries it serves', () => {
    const id = '60099999998';
    expect(detectCarrierMatch(id)).toMatchObject({ carrier: 'unknown', confidence: 'low', preferred: ['palletways'] });
    expect(recognitionAskedCarriers(id, { countryHint: 'GB' })[0]).toBe('palletways');
    expect(recognitionAskedCarriers(id, { countryHint: 'BR' })).not.toContain('palletways');
    expect(detectCarrierMatch('60199999998').candidates).not.toContain('palletways');
  });

  it('ends a hanging read inside the caller’s budget', async () => {
    const fetcher = vi.fn<typeof fetch>((_input, init) => new Promise((_resolve, reject) => {
      const signal = init?.signal;
      signal?.addEventListener('abort', () => reject(signal.reason), { once: true });
    }));
    await expect(carrier(fetcher).track({ number: DELIVERED }, { budgetMs: 20.5 })).rejects.toThrow();
    // A busy runner can spend the budget before the request starts; a request that did start was aborted.
    expect(fetcher.mock.calls.every(([, init]) => init?.signal?.aborted)).toBe(true);
    expect(fetcher).toHaveBeenCalledTimes(1);
  });

  it('routes a consignment filed under Palletways to the adapter', async () => {
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async () => page(fixture('in-transit')));
    const answer = await createTracker({ fetcher, providers: [], env: {} }).track({ number: IN_TRANSIT, carrier: 'palletways' }, { budgetMs: 3000 });
    expect(answer).toMatchObject({ carrier: 'palletways', source: 'palletways', result: { current_stage: 'in_transit' } });
    expect(fetcher.mock.calls.every(([url]) => String(url) === palletwaysStatusUrl(IN_TRANSIT))).toBe(true);
  });
});

describe('Palletways status vocabulary', () => {
  it('records every badge the map stages, with the stage the map gives it', () => {
    const recorded = statuses.entries.map(entry => normalizeStatusWording(entry.wording));
    expect(new Set(recorded).size).toBe(recorded.length);
    for (const entry of statuses.entries) {
      expect(palletwaysMappedStage(entry.wording), entry.wording).toBe(entry.stage);
      expect(palletwaysStage(entry.wording.toUpperCase())).toEqual({ stage: entry.stage, source: 'carrier_map' });
      expect(statusMap.stage(null, normalizeStatusWording(entry.wording))).toBe(entry.stage);
    }
    expect(recorded).toEqual(expect.arrayContaining(['job complete', 'delivered', 'delivery booked in', 'left the hub']));
    expect(statusMapAnswer({ carrier: 'palletways', providerCode: null, description: 'JOB COMPLETE' }))
      .toEqual({ kind: 'mapped', stage: 'delivered' });
  });
});
