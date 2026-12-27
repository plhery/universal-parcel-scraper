import { describe, expect, it, vi } from 'vitest';
import type { CarrierResult } from '../../core/result/index.js';
import { LOCATOR_SEARCH, locatorHours, PickupLocator } from './locator.js';

const READ_AT = new Date('2026-08-12T10:00:00Z');
const SHOP = 'TABAC DE L\'EXEMPLE\n1 RUE DE LA GARE\n99999 EXEMPLEVILLE';
const DAY = [['08:00', '12:30'], ['14:00', '19:00']];
const DAYS = ['MONDAY', 'TUESDAY', 'WEDNESDAY', 'THURSDAY', 'FRIDAY', 'SATURDAY'];
const open = { isClosed: false, intervals: [{ start: 800, end: 1230 }, { start: 1400, end: 1900 }] };
const normalHours: Record<string, unknown>[] = [...DAYS.map((day) => ({ day, ...open })), { day: 'SUNDAY', isClosed: true, intervals: [] }];

/** A shop as La Poste's locator describes it. */
const shop = (changes: Record<string, unknown> = {}, address: Record<string, unknown> = {}) => ({ profile: {
  name: 'Relais Pickup', geomodifier: 'TABAC DE L EXEMPLE', closed: false, timezone: 'Europe/Paris', hours: { normalHours, holidayHours: [] },
  address: { line1: '1 RUE DE LA GARE', line2: null, postalCode: '99999', countryCode: 'FR', ...address }, ...changes } });
const reply = (...entities: unknown[]) => ({ response: { entities } });
const week = (point: string, ...entities: unknown[]) => locatorHours(reply(...entities), point, READ_AT)?.week;
const WEEK = [DAY, DAY, DAY, DAY, DAY, DAY, []];

describe('the hours La Poste’s locator gives a point named by its address', () => {
  it('are those of the shop with that name, street and postcode, a closed day told', () => {
    const next = shop({ geomodifier: 'CONSIGNE EXEMPLE', hours: null });
    expect(locatorHours(reply(next, shop()), SHOP, READ_AT)).toEqual({ time_zone: 'Europe/Paris', read_at: '2026-08-12T10:00:00Z', week: WEEK });
    // DPD France leaves the house number out of some streets and keeps the shop's own accents.
    expect(week('Tabac de l’Exemple\nrue de la gare\n99999 EXEMPLEVILLE', shop())).toEqual(WEEK);
    expect(week(SHOP.replace('GARE', 'GARE FACE A LA MAIRIE'), shop({}, { line2: 'FACE A LA MAIRIE' }))).toEqual(WEEK);
    expect(week(SHOP.replace(/^.*/, 'LA POSTE DE EXEMPLE CENTRE'), shop({ name: 'La Poste', geomodifier: 'EXEMPLE CENTRE' }))).toEqual(WEEK);
  });

  it('are none for another shop, for two alike, or for one that is shut or gives none', () => {
    for (const other of [shop({ geomodifier: 'EPICERIE' }), shop({}, { postalCode: '99998' }), shop({}, { line1: '11 RUE DE LA GARE' }), shop({}, { countryCode: 'BE' }),
      shop({ closed: true }), shop({ hours: null }), shop({ hours: { normalHours: normalHours.map(({ day }) => ({ day, isClosed: true, intervals: [] })), holidayHours: [] } }), shop({ geomodifier: null }), shop({ address: null }), {}, null]) expect(week(SHOP, other)).toBeUndefined();
    expect(week(SHOP, shop(), shop())).toBeUndefined();
    for (const odd of [null, [], {}, { response: null }, { response: { entities: {} } }]) expect(locatorHours(odd, SHOP)).toBeNull();
  });
});

describe('a parcel waiting at a French point', () => {
  const waiting = (changes: Partial<CarrierResult> = {}): CarrierResult => ({ status: 'available_for_pickup', current_stage: 'ready_for_pickup', pickup_point: SHOP, events: [], ...changes });
  const replying = (answer: () => Response | Promise<Response>) => vi.fn<typeof fetch>(async () => answer());

  it('gets the hours of its point, asked once a day', async () => {
    const fetcher = replying(() => Response.json(reply(shop())));
    const locator = new PickupLocator(fetcher);
    for (let read = 0; read < 2; read += 1) expect(await locator.withHours(waiting(), { leftMs: 9_000 })).toMatchObject({ pickup_point: SHOP, pickup_hours: { week: WEEK } });
    expect(fetcher).toHaveBeenCalledOnce();
    expect(String(fetcher.mock.calls[0]![0] as string)).toBe(`${LOCATOR_SEARCH}?q=1+RUE+DE+LA+GARE+99999+EXEMPLEVILLE`);
  });

  it('asks nothing on the way, for a point abroad or without an address, or with no time left', async () => {
    const fetcher = replying(() => Response.json(reply(shop())));
    const locator = new PickupLocator(fetcher);
    for (const result of [waiting({ current_stage: 'in_transit' }), waiting({ destination_country: 'DE' }), waiting({ pickup_point: 'EXEMPLE BP' }), waiting({ pickup_point: undefined })]) {
      expect(await locator.withHours(result, { leftMs: 9_000 })).toBe(result);
    }
    await locator.withHours(waiting(), { leftMs: 600 });
    expect(fetcher).not.toHaveBeenCalled();
  });

  it('keeps its history and its point when the locator fails, and ends only for the caller', async () => {
    for (const answer of [() => new Response('', { status: 503 }), () => new Response('<html>'), () => Promise.reject(new TypeError('fetch failed'))]) {
      const result = waiting();
      expect(await new PickupLocator(replying(answer)).withHours(result, { leftMs: 9_000 })).toEqual(result);
    }
    const reason = new Error('cancelled');
    await expect(new PickupLocator(replying(() => Promise.reject(reason))).withHours(waiting(), { leftMs: 9_000, signal: AbortSignal.abort(reason) })).rejects.toBe(reason);
  });
});
