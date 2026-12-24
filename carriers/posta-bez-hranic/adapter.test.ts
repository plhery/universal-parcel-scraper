import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { deliveryHandoff } from '../../core/catalog/handoff.js';
import { statusMapAnswer } from '../../core/catalog/statusMaps.js';
import { carrierTrackingNumber, normalizeTrackingNumber } from '../../core/detection/normalize.js';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { viewerText } from '../../testing/viewerText.js';
import { adapter, postaBezHranicDetailUrl } from './adapter.js';
import { normalizePostaBezHranicNumber, parsePostaBezHranic } from './parser.js';
import { statusMap } from './status.js';
import statuses from './statuses.json' with { type: 'json' };
import numbers from './numbers.json' with { type: 'json' };

const fixture = (name: string) => readFileSync(new URL(`./fixtures/${name}.html`, import.meta.url), 'utf8');
const [SPEEDY, SMARTPOSTI] = numbers.records.map((record) => record.number) as [string, string];
const UNKNOWN = '4728-ZZ99887766';
const html = (body: string, init: ResponseInit = {}) => new Response(body, { ...init, headers: { 'Content-Type': 'text/html; charset=utf-8' } });
const carrier = (fetcher: typeof fetch) => adapter({ fetcher, recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });
/** The Speedy sample's page as another number's. */
const asNumber = (page: string, from: string, to: string) => page.split(from).join(to);

describe('Pošta bez hranic numbers', () => {
  it('takes the client id, a hyphen and the reference, and keeps the hyphen', () => {
    expect(normalizePostaBezHranicNumber(` ${SPEEDY} `)).toBe(SPEEDY.toUpperCase());
    expect(normalizePostaBezHranicNumber(SMARTPOSTI.replace('-', '–'))).toBe(SMARTPOSTI);
    expect(carrierTrackingNumber(SPEEDY, 'posta-bez-hranic')).toBe(SPEEDY.toUpperCase());
    expect(carrierTrackingNumber(SPEEDY, 'dpd')).toBe(normalizeTrackingNumber(SPEEDY));
    for (const other of ['', '4728bb267563', '12-ABCDEF', '123456-ABCDEF', '4728-AB', '4728-AB/12345', '4728-ABC-123', `12345-${'A'.repeat(15)}`]) {
      expect(() => normalizePostaBezHranicNumber(other), other).toThrow('needs a package number');
    }
    expect(postaBezHranicDetailUrl('4728-ABC123')).toBe('https://tracking.postabezhranic.cz/detail-4728-ABC123');
  });
});

describe('Pošta bez hranic parser', () => {
  it('reads the Speedy sample: heading, scans on their wall clock, weight and the hand-off to Speedy', () => {
    const result = parsePostaBezHranic(fixture('delivered-speedy'), SPEEDY);
    expect(result).toMatchObject({
      status: 'delivered', current_stage: 'delivered', current_stage_source: 'carrier_map', provider_code: '4',
      last_status_text: 'Your package was delivered!', last_update: null, last_update_local: '2026-05-09T10:49:00',
      weight_kg: 0.58, delivery_carrier: 'speedy', delivery_tracking_number: '63573409970', receiver_address: 'TARGET CITY',
    });
    expect(viewerText(result)).not.toContain('TARGET CITY');
    expect(parsePostaBezHranic(fixture('delivered-speedy').replace('TARGET CITY', ''), SPEEDY)).not.toHaveProperty('receiver_address');
    expect(result.events!).toHaveLength(8);
    expect(result.events![0]).toEqual({ local_time: '2026-05-09T10:49:00', description: 'Delivered', stage: 'delivered', stage_source: 'carrier_map' });
    expect(result.events!.at(-1)).toMatchObject({ local_time: '2026-04-30T21:06:00', description: 'Shipment data received', stage: 'registered' });
    expect(result.events!.every((event) => !event.location && !event.time)).toBe(true);
    expect(deliveryHandoff('posta-bez-hranic', SPEEDY.toUpperCase(), result)).toEqual({ carrier: 'speedy', number: '63573409970', basis: 'partner' });
  });

  it('keeps SmartPosti\'s number without naming a carrier the page cannot pin to one network', () => {
    const result = parsePostaBezHranic(fixture('delivered-smartposti'), SMARTPOSTI);
    expect(result).toMatchObject({ current_stage: 'delivered', delivery_tracking_number: '00264300487119674927', weight_kg: 0.61 });
    expect(result.delivery_carrier).toBeUndefined();
    expect(result.events!.map((event) => event.description)).toEqual(['Exception', 'Delivery', 'Out for delivery', 'Sorting', 'Sorting', 'EDI message']);
    expect(result.events![0]!.stage).toBeUndefined();
  });

  it('reads a returned parcel from its heading and keeps a named area', () => {
    const page = fixture('delivered-speedy').replace('trackimages/4_green.json', 'trackimages/6_green.json')
      .replace('Your package was delivered!', 'Your package was returned!')
      .replace('Area unknown', 'Sofia');
    const result = parsePostaBezHranic(page, SPEEDY);
    expect(result).toMatchObject({ status: 'exception', current_stage: 'returned', provider_code: '6' });
    expect(result.events![0]!.location).toBe('Sofia');
  });

  it('falls back to the newest scan under a heading it does not know', () => {
    const page = fixture('delivered-speedy').replace('trackimages/4_green.json', 'trackimages/2_green.json')
      .replace('Your package was delivered!', 'Lorem ipsum');
    expect(parsePostaBezHranic(page, SPEEDY)).toMatchObject({ provider_code: '2', current_stage: 'delivered', last_status_text: 'Lorem ipsum' });
  });

  it('reads a page without dated scans as a listed parcel that still hands off', () => {
    const page = fixture('delivered-speedy').split('<div class="row py-2 delivery-detail-row">')[0]! + '<div><a href="#">Hide details</a></div>'
      + fixture('delivered-speedy').split('<div><a href="#" onclick="document.getElementById(\'delivery-details\').classList.toggle(\'d-none\'); return false">Hide details</a></div>')[1]!;
    expect(() => parsePostaBezHranic(page, SPEEDY)).toThrow(expect.objectContaining({
      kind: 'indeterminate', reason: 'listed', deliveryCarrier: 'speedy', deliveryTrackingNumber: '63573409970' }));
  });

  it('reads only the tracker\'s own notice for that number as not found', () => {
    expect(() => parsePostaBezHranic(fixture('not-found'), UNKNOWN)).toThrow(expect.objectContaining({ kind: 'not_found' }));
    // The notice for another number is not an answer for this one.
    expect(() => parsePostaBezHranic(fixture('not-found'), '4728-ZZ99887767')).toThrow(expect.objectContaining({ kind: 'schema' }));
    expect(() => parsePostaBezHranic(fixture('delivered-speedy'), '4728-BB267564')).toThrow(expect.objectContaining({ kind: 'schema' }));
  });

  it('keeps challenges and malformed pages apart from a missing parcel', () => {
    expect(() => parsePostaBezHranic('<html><title>Just a moment...</title><div id="cf-chl-widget"></div></html>', SPEEDY))
      .toThrow(expect.objectContaining({ kind: 'challenge' }));
    expect(() => parsePostaBezHranic('<html><body>Maintenance</body></html>', SPEEDY)).toThrow(expect.objectContaining({ kind: 'schema' }));
    expect(() => parsePostaBezHranic(fixture('delivered-speedy').replace('9.5.2026 10:49', '31.2.2026 10:49'), SPEEDY))
      .toThrow(expect.objectContaining({ kind: 'schema' }));
    expect(() => parsePostaBezHranic(fixture('delivered-speedy').replace('<div class="">Delivered</div>', '<span>Delivered</span>'), SPEEDY))
      .toThrow(expect.objectContaining({ kind: 'schema' }));
    expect(() => parsePostaBezHranic(fixture('delivered-speedy').replace('id="package-info-header"', 'id="other"'), SPEEDY))
      .toThrow(expect.objectContaining({ kind: 'schema' }));
  });
});

describe('Pošta bez hranic adapter', () => {
  it('asks the detail page for the whole number in English', async () => {
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async () => html(fixture('delivered-speedy')));
    await expect(carrier(fetcher).track({ number: SPEEDY })).resolves.toMatchObject({ current_stage: 'delivered' });
    expect(fetcher).toHaveBeenCalledTimes(1);
    const [url, init] = fetcher.mock.calls[0]!;
    expect(String(url)).toBe(`https://tracking.postabezhranic.cz/detail-${SPEEDY.toUpperCase()}`);
    expect(init).toMatchObject({ redirect: 'manual', signal: expect.any(AbortSignal), headers: expect.objectContaining({ 'Accept-Language': 'en' }) });
    expect(carrier(fetcher)).toMatchObject({ id: 'posta-bez-hranic', recordsSteps: true, steps: ['direct', 'retry'] });
  });

  it('refuses a number without its hyphen before any request', async () => {
    const fetcher = vi.fn<typeof fetch>();
    await expect(carrier(fetcher).track({ number: normalizeTrackingNumber(SPEEDY) })).rejects.toMatchObject({ kind: 'invalid_input' });
    expect(fetcher).not.toHaveBeenCalled();
  });

  it('reads the not-found page, and keeps refusals and redirects apart from it', async () => {
    const answer = async (response: () => Response, number = UNKNOWN) => carrier(vi.fn<typeof fetch>().mockImplementation(async () => response()))
      .track({ number }, { budgetMs: 2000 }).catch((error: unknown) => error);
    expect(await answer(() => html(fixture('not-found')))).toMatchObject({ kind: 'not_found' });
    expect(await answer(() => html('', { status: 429 }))).toMatchObject({ kind: 'rate_limited' });
    expect(await answer(() => html('<title>Attention Required!</title>', { status: 403 }))).not.toMatchObject({ kind: 'not_found' });
    expect(await answer(() => new Response(null, { status: 302, headers: { Location: 'https://tracking.postabezhranic.cz/' } }))).toMatchObject({ kind: 'schema' });
    expect(await answer(() => html(asNumber(fixture('delivered-speedy'), '4728-bb267563', '4728-zz99887766')))).toMatchObject({ current_stage: 'delivered' });
  });
});

describe('Pošta bez hranic status map', () => {
  it('maps every recorded heading and wording', () => {
    for (const entry of statuses.entries) {
      const code = 'code' in entry ? entry.code : undefined;
      expect(statusMapAnswer({ carrier: 'posta-bez-hranic', providerCode: code, description: entry.wording }), entry.wording).toMatchObject({ stage: entry.stage });
      expect(statusMap.stage(code ?? null, entry.wording)).toBe(entry.stage);
    }
  });
});
