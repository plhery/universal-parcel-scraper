import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { NotFoundError, SchemaError } from '../../core/errors/index.js';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { viewerText } from '../../testing/viewerText.js';
import {
  adapter,
  CChezVousTracker,
  cChezVousTrackingUrl,
  normalizeCChezVousCredential,
  parseCChezVousTrackingHtml,
} from './adapter.js';
import { deliveryKind, parcelStep, stepDetails } from './status.js';

const here = path.dirname(fileURLToPath(import.meta.url));
// C Chez Vous publishes this identifier as an example on its official tracking
// page: https://www.cchezvous.fr/suivi-colis. The fixture below is a fully
// synthetic provider-shaped record; no customer shipment data is retained.
const OFFICIAL_EXAMPLE_NUMBER = 'FGRC45BKLM';
const CAPABILITIES: readonly string[] = JSON.parse(
  readFileSync(path.join(here, 'carrier.json'), 'utf8'),
).capabilities;
const PRIVATE_PLACEHOLDERS = [
  'PRIVATE INTERNAL PARCEL',
  'private@example.test',
  'PRIVATE PHONE',
  'PRIVATE ARTICLE',
  'PRIVATE DEALER ADDRESS',
];

function trackingPage(overrides: Record<string, unknown> = {}): string {
  const base = JSON.parse(
    readFileSync(path.join(here, 'fixtures', 'regional-transit.json'), 'utf8'),
  ) as Record<string, unknown>;
  const payload = { ...base, ...overrides };
  const encoded = JSON.stringify(payload).replaceAll('&', '&amp;').replaceAll('"', '&quot;');
  return `<!doctype html><html><body>
    <h1>Votre commande : <span class="title--tertiary">${String(payload.package_number)}</span></h1>
    <tracking :tracking-results="${encoded}"></tracking>
  </body></html>`;
}

afterEach(() => vi.restoreAllMocks());

describe('C Chez Vous combined tracking credential', () => {
  it('accepts order IDs and restores the official --postcode composite form', () => {
    expect(normalizeCChezVousCredential(` ${OFFICIAL_EXAMPLE_NUMBER.toLowerCase()} `))
      .toBe(OFFICIAL_EXAMPLE_NUMBER);
    expect(normalizeCChezVousCredential('4TZKO156790--59600')).toBe('4TZKO156790--59600');
    // The shared package normalizer removes punctuation before carrier dispatch.
    expect(normalizeCChezVousCredential('4TZKO15679059600')).toBe('4TZKO156790--59600');
    // A shop's own reference, as the page's address needs it.
    expect(normalizeCChezVousCredential('zzz_000000')).toBe('ZZZ_000000');

    for (const value of [
      'SHORT',
      'ABCDEFGHIJ',
      'FGRC45BKLM--59600',
      '4TZKO156790--96000',
      '4TZKO156790--ABCDE',
      '4TZKO156790--5960',
      'FGRC45BKLM?admin=true',
      'FGRC45BKLÉ',
      '_ZZZ000000',
      'ZZZ__000000',
    ]) expect(() => normalizeCChezVousCredential(value)).toThrow();
  });

  it('builds the official path without allowing path or query injection', () => {
    expect(cChezVousTrackingUrl(OFFICIAL_EXAMPLE_NUMBER))
      .toBe(`https://www.cchezvous.fr/suivi-colis/${OFFICIAL_EXAMPLE_NUMBER}`);
    expect(cChezVousTrackingUrl('4TZKO15679059600'))
      .toBe('https://www.cchezvous.fr/suivi-colis/4TZKO156790--59600');
  });
});

describe('C Chez Vous step map', () => {
  it('reads the five steps of a home delivery and nothing else', () => {
    expect(stepDetails(parcelStep(5))).toMatchObject({ stage: 'delivered' });
    expect(stepDetails(parcelStep(1))).toMatchObject({ stage: 'registered' });
    for (const value of [6, 4.5, '4', null]) {
      expect(stepDetails(parcelStep(value))).toBeNull();
    }
  });

  it("reads step 0 as the first step, as the page's script does", () => {
    expect(stepDetails(parcelStep(0))).toMatchObject({ stage: 'registered' });
    expect(stepDetails(parcelStep(0, 'pickup'), 'pickup')).toMatchObject({ stage: 'registered' });
  });

  it('reads "En livraison" as the trip to the regional platform, not the delivery round', () => {
    expect(stepDetails(parcelStep(4))).toEqual({ status: 'in_transit', stage: 'in_transit',
      description: 'Commande en route vers la plateforme régionale' });
  });

  it("reads a pickup-point order's own steps", () => {
    expect(deliveryKind('EMP')).toBe('pickup');
    for (const value of ['LAD', 'R2C', undefined, null]) expect(deliveryKind(value)).toBe('home');
    expect(stepDetails(parcelStep(4, 'pickup'), 'pickup')).toMatchObject({ stage: 'in_transit' });
    expect(stepDetails(parcelStep(5, 'pickup'), 'pickup')).toMatchObject({ status: 'out_for_delivery', stage: 'ready_for_pickup' });
    expect(stepDetails(parcelStep(6, 'pickup'), 'pickup')).toMatchObject({ status: 'delivered', stage: 'delivered' });
    for (const value of [2, 7]) expect(stepDetails(parcelStep(value, 'pickup'), 'pickup')).toBeNull();
  });
});

describe('C Chez Vous response normalization', () => {
  it('parses a provider-shaped fixture with the shop, the recipient\'s name and address, and excludes their contact and the articles', () => {
    const result = parseCChezVousTrackingHtml(trackingPage(), OFFICIAL_EXAMPLE_NUMBER);

    expect(result).toEqual({
      status: 'in_transit',
      current_stage: 'in_transit',
      last_status_text: 'Commande en route vers la plateforme régionale',
      last_update: null,
      expected_delivery: '2024-01-02 08:00–13:00',
      sender_name: 'SYNTHETIC SHOP',
      receiver_name: 'SYNTHETIC RECIPIENT',
      receiver_address: '10 SYNTHETIC STREET',
      timezone: 'Europe/Paris',
      events: [{ description: 'Commande en route vers la plateforme régionale', stage: 'in_transit' }],
    });
    expect(viewerText(result)).not.toMatch(/SYNTHETIC RECIPIENT|SYNTHETIC STREET/);
    const serialized = JSON.stringify(result);
    for (const privateValue of PRIVATE_PLACEHOLDERS) {
      expect(serialized).not.toContain(privateValue);
    }
    // The page's script shows the marketplace's name before the shop's.
    const dealer = parseCChezVousTrackingHtml(trackingPage({ eDealer: { name: 'SYNTHETIC MARKETPLACE' } }), OFFICIAL_EXAMPLE_NUMBER);
    expect(dealer.sender_name).toBe('SYNTHETIC MARKETPLACE');
    expect(parseCChezVousTrackingHtml(trackingPage({ shop_name: null }), OFFICIAL_EXAMPLE_NUMBER)).not.toHaveProperty('sender_name');
    // An `R2C` order's goods were sold on that shop's site by somebody else.
    for (const type of ['R2C', 'REP']) {
      const resold = parseCChezVousTrackingHtml(trackingPage({ delivery_type: type }), OFFICIAL_EXAMPLE_NUMBER);
      for (const field of ['sender_name', 'receiver_name', 'receiver_address', 'pickup_point']) expect(resold, type).not.toHaveProperty(field);
      expect(resold.expected_delivery, type).toBe(type === 'REP' ? null : '2024-01-02 08:00–13:00');
    }
    // The booked window keeps its hours on the Paris clock, not the page's wording.
    expect(serialized).not.toContain('08h00');
    // A parcel without them leaves them to the order's other parcels.
    const later = parseCChezVousTrackingHtml(trackingPage({ parcels: [{ parcelStep: 4 }, { parcelStep: 4, pickupName: 'SYNTHETIC RECIPIENT' }] }),
      OFFICIAL_EXAMPLE_NUMBER);
    expect(later.receiver_name).toBe('SYNTHETIC RECIPIENT');
    expect(later).not.toHaveProperty('receiver_address');
  });

  it('reads the booked window on the appointment day, else the day alone', () => {
    const estimate = (parcels: Record<string, unknown>[]) =>
      parseCChezVousTrackingHtml(trackingPage({ parcels }), OFFICIAL_EXAMPLE_NUMBER).expected_delivery;
    expect(estimate([{ parcelStep: 4, date: '2024-01-02T13:00:00Z', dateMessage: 'Entre 14h00 et 18h30' }]))
      .toBe('2024-01-02 14:00–18:30');
    // A window it cannot read, or a window that ends before it starts, leaves the day.
    for (const dateMessage of [undefined, null, '', 'Matin', 'Entre 8h et 13h', 'Entre 13h00 et 08h00']) {
      expect(estimate([{ parcelStep: 4, date: '2024-01-02T07:00:00Z', dateMessage }])).toBe('2024-01-02');
    }
    // Parcels booked on the latest day span their windows; one without a window leaves the day.
    expect(estimate([
      { parcelStep: 4, date: '2024-01-01T07:00:00Z', dateMessage: 'Entre 07h00 et 09h00' },
      { parcelStep: 4, date: '2024-01-02T07:00:00Z', dateMessage: 'Entre 08h00 et 13h00' },
      { parcelStep: 4, date: '2024-01-02T12:00:00Z', dateMessage: 'Entre 13h00 et 17h00' },
    ])).toBe('2024-01-02 08:00–17:00');
    expect(estimate([
      { parcelStep: 4, date: '2024-01-02T07:00:00Z', dateMessage: 'Entre 08h00 et 13h00' },
      { parcelStep: 4, date: '2024-01-02T12:00:00Z' },
    ])).toBe('2024-01-02');
  });

  it('returns every capability declared in carrier.json', () => {
    const result = parseCChezVousTrackingHtml(trackingPage(), OFFICIAL_EXAMPLE_NUMBER);
    const atPoint = parseCChezVousTrackingHtml(trackingPage({ delivery_type: 'EMP',
      parcels: [{ parcelStep: 5, date: '2024-01-02T07:00:00Z', pickupName: 'SYNTHETIC POINT', address: '1 SYNTHETIC SQUARE' }] }), OFFICIAL_EXAMPLE_NUMBER);
    const checks: Record<string, () => boolean> = {
      eta: () => result.expected_delivery != null,
      pickup_point: () => atPoint.pickup_point != null,
      sender_name: () => result.sender_name != null,
    };
    expect(CAPABILITIES.length).toBeGreaterThan(0);
    for (const capability of CAPABILITIES) {
      expect(checks[capability], `no check for capability ${capability}`).toBeDefined();
      expect(checks[capability]!(), `capability ${capability} is declared but never returned`).toBe(true);
    }
  });

  it('uses the least-advanced parcel and does not retain a fulfilled expected date', () => {
    const result = parseCChezVousTrackingHtml(trackingPage({
      parcels: [
        { parcelStep: 5, date: '2024-01-02T07:00:00Z' },
        { parcelStep: 3, date: '2024-01-03T07:00:00Z' },
      ],
    }), OFFICIAL_EXAMPLE_NUMBER);
    expect(result).toMatchObject({
      status: 'in_transit',
      expected_delivery: '2024-01-03',
      events: [{ stage: 'in_transit' }],
    });

    const delivered = parseCChezVousTrackingHtml(trackingPage({
      parcels: [{ parcelStep: 5, date: '2024-01-02T07:00:00Z' }],
    }), OFFICIAL_EXAMPLE_NUMBER);
    expect(delivered).toMatchObject({ status: 'delivered', expected_delivery: null });
  });

  it('keeps a pickup-point order waiting at the point until it is collected', () => {
    const waiting = parseCChezVousTrackingHtml(trackingPage({
      delivery_type: 'EMP',
      parcels: [{ parcelStep: 5, date: '2024-01-02T07:00:00Z', pickupName: 'SYNTHETIC POINT', address: '1 SYNTHETIC SQUARE' }],
    }), OFFICIAL_EXAMPLE_NUMBER);
    expect(waiting).not.toHaveProperty('receiver_name');
    expect(waiting).not.toHaveProperty('receiver_address');
    expect(waiting).toMatchObject({
      pickup_point: 'SYNTHETIC POINT\n1 SYNTHETIC SQUARE',
      status: 'out_for_delivery',
      current_stage: 'ready_for_pickup',
      last_status_text: 'Commande disponible au point retrait',
      expected_delivery: '2024-01-02',
    });

    const collected = parseCChezVousTrackingHtml(trackingPage({
      delivery_type: 'EMP',
      parcels: [{ parcelStep: 6, date: '2024-01-02T07:00:00Z' }],
    }), OFFICIAL_EXAMPLE_NUMBER);
    expect(collected).toMatchObject({ status: 'delivered', current_stage: 'delivered', expected_delivery: null });
  });

  it("reads an order filed under a shop's own reference", () => {
    const result = parseCChezVousTrackingHtml(trackingPage({ package_number: 'ZZZ_000000',
      parcels: [{ parcelStep: 0, date: '2024-01-02T07:00:00Z' }] }), 'ZZZ_000000');
    expect(result).toMatchObject({ status: 'pending', current_stage: 'registered', expected_delivery: '2024-01-02' });
    expect(cChezVousTrackingUrl('ZZZ_000000')).toBe('https://www.cchezvous.fr/suivi-colis/ZZZ_000000');
  });

  it('reports an order with an unknown step without a stage', () => {
    const result = parseCChezVousTrackingHtml(trackingPage({
      parcels: [
        { parcelStep: 4, date: '2024-01-02T07:00:00Z' },
        { parcelStep: 6, date: '2024-01-03T07:00:00Z' },
      ],
    }), OFFICIAL_EXAMPLE_NUMBER);
    expect(result).toMatchObject({
      status: 'unknown',
      last_status_text: 'Suivi C Chez Vous',
      events: [{ description: 'Suivi C Chez Vous' }],
    });
    expect(result.current_stage).toBeUndefined();
    expect(result.events?.[0]?.stage).toBeUndefined();
  });

  it('rejects mismatched, not-found, and malformed pages', () => {
    expect(() => parseCChezVousTrackingHtml(
      trackingPage({ package_number: 'ZZZZZZZZZ0' }),
      OFFICIAL_EXAMPLE_NUMBER,
    )).toThrow(SchemaError);
    expect(() => parseCChezVousTrackingHtml(
      trackingPage({ package_number: 'ZZZZZZZZZ0' }),
      OFFICIAL_EXAMPLE_NUMBER,
    )).toThrow('different shipment');
    expect(() => parseCChezVousTrackingHtml(
      '<div class="alert">La commande est introuvable</div>',
      OFFICIAL_EXAMPLE_NUMBER,
    )).toThrow(NotFoundError);
    expect(() => parseCChezVousTrackingHtml(
      '<html><body>Generic tracking page</body></html>',
      OFFICIAL_EXAMPLE_NUMBER,
    )).toThrow('did not return tracking details');
  });
});

describe('C Chez Vous tracker', () => {
  it('uses a bounded direct request and parses a matching page', async () => {
    const fetcher = vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(trackingPage()));

    await expect(new CChezVousTracker({ timeoutMs: 1_000 }).fetch(OFFICIAL_EXAMPLE_NUMBER))
      .resolves.toMatchObject({ status: 'in_transit' });
    expect(fetcher.mock.calls[0]?.[0]).toBe(cChezVousTrackingUrl(OFFICIAL_EXAMPLE_NUMBER));
    expect(fetcher.mock.calls[0]?.[1]).toMatchObject({
      cache: 'no-store',
      redirect: 'manual',
    });
  });

  it('maps the official wrong-number redirect and a 404 to a clean not-found error', async () => {
    const fetcher = vi.spyOn(globalThis, 'fetch');
    fetcher.mockResolvedValueOnce(new Response(null, {
      status: 302,
      headers: { Location: '/suivi-colis' },
    }));
    await expect(new CChezVousTracker().fetch('ZZZZZZZZZ0')).rejects.toMatchObject({
      name: 'NotFoundError',
      provider: 'C Chez Vous',
      message: 'C Chez Vous could not locate the shipment',
      kind: 'not_found',
      status: 404,
    });

    fetcher.mockResolvedValueOnce(new Response('Not found', { status: 404 }));
    await expect(new CChezVousTracker().fetch('ZZZZZZZZZ0'))
      .rejects.toMatchObject({ status: 404 });
  });
});

describe('C Chez Vous recognition', () => {
  const carrier = (fetcher: typeof fetch) =>
    adapter({ fetcher, trawl: null, browserExecutablePath: null, recorder: NOOP_RECORDER, env: {} });

  it('knows an order whose page names it and not one redirected to the form', async () => {
    const fetcher = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(new Response(trackingPage()))
      .mockResolvedValueOnce(new Response(null, { status: 302, headers: { Location: '/suivi-colis' } }));

    await expect(carrier(fetcher).recognize!(OFFICIAL_EXAMPLE_NUMBER)).resolves.toMatchObject({ known: true });
    await expect(carrier(fetcher).recognize!('ZZZZ00ZZZ0')).resolves.toEqual({ known: false });
  });

  it('does not ask about a reference the order page cannot take', async () => {
    const fetcher = vi.fn<typeof fetch>();

    await expect(carrier(fetcher).recognize!('ZZZ')).resolves.toEqual({ known: false });
    expect(fetcher).not.toHaveBeenCalled();
  });
});
