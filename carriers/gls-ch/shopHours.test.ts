import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { normalizeCarrierResult } from '../../core/result/index.js';
import type { JsonObject } from '../../core/types.js';
import { GLSGermanyTracker } from '../gls-de/adapter.js';
import { GLSSwitzerlandTracker } from './adapter.js';
import { glsShopHours, glsShopKey } from './shopHours.js';

const NUMBER = '999999999916';
const KEY = 'GLS_CH/2760000000';
const HOST = 'api.gls-group.net';
// A Sunday.
const READ = Date.parse('2026-12-27T12:00:00Z');
const detail = (): JsonObject => JSON.parse(readFileSync(new URL('./fixtures/detail-parcelshop.json', import.meta.url), 'utf8')) as JsonObject;
const at = (weekday: string, ...hours: [string, string][]) => ({ weekday, hours: hours.map(([openingTime, closingTime]) => ({ openingTime, closingTime })) });
/** The directory's answer in its own shape, for the shop of the synthetic parcel. */
const shop = (more: JsonObject = {}, address: JsonObject = {}): JsonObject => ({
  partnerId: 'GLS_CH', parcelShopId: '2760000000', name: 'Kiosk Altstetten', type: 'SHOP', vacations: [],
  address: { street: 'Badenerstrasse', houseNumber: '100', city: 'Zurich', zipCode: '8048', countryCode: 'CH', ...address },
  openingDays: [at('MON', ['14:00', '18:00'], ['08:00', '12:00']), at('TUE', ['08:00', '18:00']), at('WED', ['08:00', '18:00']),
    at('THU', ['08:00', '16:00']), at('SAT', ['09:00', '24:00'])],
  ...more,
});
const WEEK = [[['08:00', '12:00'], ['14:00', '18:00']], [['08:00', '18:00']], [['08:00', '18:00']], [['08:00', '16:00']], [], [['09:00', '24:00']], []];
const read = (more?: JsonObject, address?: JsonObject) => glsShopHours(shop(more, address), KEY, '8048', READ);

describe('GLS ParcelShop hours', () => {
  it('reads the week of the shop asked, a day the directory leaves out closed', () => {
    expect(read()).toEqual({ time_zone: 'Europe/Zurich', read_at: '2026-12-27T12:00:00Z', week: WEEK });
    const always = ['MON', 'TUE', 'WED', 'THU', 'FRI', 'SAT', 'SUN'].map((day) => at(day, ['00:00', '24:00']));
    expect(read({ type: 'LOCKER', openingDays: always })?.week).toEqual(Array.from({ length: 7 }, () => [['00:00', '24:00']]));
    // One in a building, whose own hours the note points to.
    expect(read({ type: 'LOCKER', openingDays: always }, { additionalInfo: 'Bitte beachten Sie die Öffnungszeiten der Filiale.' })).toBeNull();
  });

  it('tells the days of a vacation closed, and nothing of a shop closed for the week to come', () => {
    expect(read({ vacations: [{ startDate: '2026-12-31', endDate: '2027-01-02' }, { startDate: '2027-03-01', endDate: '2027-03-09' }] }))
      .toMatchObject({ week: WEEK, days: { '2026-12-31': [], '2027-01-01': [], '2027-01-02': [] } });
    for (const more of [
      { vacations: [{ startDate: '2026-11-15', endDate: '2028-01-15' }] }, { vacations: [{ startDate: '2026-11-15' }] }, { vacations: [{ startDate: 'soon' }] },
      { inMaintenanceFrom: '2026-12-20' }, { inMaintenanceFrom: '2026-12-20', inMaintenanceTo: '2026-12-28' },
    ]) expect(read(more), JSON.stringify(more)).toBeNull();
    expect(read({ inMaintenanceFrom: '2026-12-01', inMaintenanceTo: '2026-12-20' })?.week).toEqual(WEEK);
  });

  it('gives none for another shop, a private one, or days it cannot read', () => {
    for (const [more, address] of [
      [{ parcelShopId: '2760000001' }], [{ partnerId: 'GLS_DE' }], [{}, { zipCode: '8004' }], [{ type: 'KEEPER' }], [{ openingDays: [] }], [{ openingDays: undefined }],
      [{ openingDays: [at('MON', ['08:00', '18:00']), at('MON', ['09:00', '12:00'])] }], [{ openingDays: [at('Montag', ['08:00', '18:00'])] }],
    ] as [JsonObject, JsonObject?][]) expect(read(more, address), JSON.stringify(more)).toBeNull();
    expect(glsShopHours({ errors: [] }, KEY, '8048')).toBeNull();
    // A day whose times make no sense stays unknown beside the others.
    expect(read({ openingDays: [at('MON', ['18:00', '08:00']), at('TUE', ['08:00', '18:00'])] })?.week?.slice(0, 2)).toEqual([null, [['08:00', '18:00']]]);
  });

  it("composes the shop's id as the page's map does", () => {
    const area = { postalArea: { countryCode: 'DE' } };
    expect(glsShopKey({ parcelShop: { fullPsID: 'PCH_CH-4928', psID: '4928', address: area } })).toBe('PCH_CH/4928');
    expect(glsShopKey({ parcelShop: { psID: '2760000000', address: area } })).toBe('GLS_DE/2760000000');
    for (const parcelShop of [undefined, { psID: '2760000000' }, { address: area }, { psID: '../2760', address: area }]) expect(glsShopKey({ parcelShop })).toBeNull();
  });

  describe.each([['Switzerland', GLSSwitzerlandTracker], ['Germany', GLSGermanyTracker]] as const)('on GLS %s', (_, Tracker) => {
    const setup = (parcel: JsonObject, answer: (init?: RequestInit) => Response | Promise<Response>) => {
      const asked: string[] = [];
      const tracker = new Tracker({ fetcher: async (input, init) => {
        const url = new URL(String(input));
        if (url.host !== HOST) return Response.json(url.pathname.includes('rstt029') ? { tuStatus: [{ tuNo: NUMBER, progressBar: { statusInfo: 'INTRANSIT' } }] } : parcel);
        asked.push(url.pathname);
        return answer(init);
      } });
      return { asked, tracker, track: () => tracker.fetch(NUMBER, '8000') };
    };

    it('shows when the ParcelShop a parcel waits at is open, asked once a day', async () => {
      const { asked, track } = setup(detail(), () => Response.json(shop()));
      expect(normalizeCarrierResult(await track())).toMatchObject({ current_stage: 'ready_for_pickup',
        pickup_point: 'Kiosk Altstetten\nBadenerstrasse 100\n8048 Zurich', pickup_hours: { time_zone: 'Europe/Zurich', week: WEEK } });
      expect(await track()).toHaveProperty('pickup_hours');
      expect(asked).toEqual([`/parcel-shop-management/v2/active-public-parcel-shops/${KEY}`]);
    });

    it('asks nothing for a parcel on its way or collected', async () => {
      const moving = { ...detail(), progressBar: { statusInfo: 'INTRANSIT' }, history: (detail().history as JsonObject[]).slice(1) };
      const collected = { ...detail(), progressBar: { statusInfo: 'DELIVERED' },
        history: [{ date: '21-Jun-2026', time: '10:00', evtDscr: 'The parcel has been delivered.' }, ...detail().history as JsonObject[]] };
      for (const parcel of [moving, collected]) {
        const { asked, track } = setup(parcel, () => Response.json(shop()));
        expect(await track()).not.toHaveProperty('pickup_hours');
        expect(asked).toEqual([]);
      }
    });

    it('keeps the history and the point when the directory fails or no longer lists the shop', async () => {
      const down: ((init?: RequestInit) => Response | Promise<Response>)[] = [
        () => new Response('down', { status: 503 }), () => new Response('<html>'), () => Promise.reject(new TypeError('fetch failed')),
        () => Response.json({ errors: [{ type: '404-RESOURCE-NOT-FOUND' }] }, { status: 404 }), () => new Response('x'.repeat(300_000)),
      ];
      for (const answer of down) {
        const result = await setup(detail(), answer).track();
        expect(result).toMatchObject({ current_stage: 'ready_for_pickup', pickup_point: expect.stringContaining('Kiosk Altstetten') });
        expect(result.events).toHaveLength(2);
        expect(result).not.toHaveProperty('pickup_hours');
      }
    });

    it('stops when the lookup is cancelled', async () => {
      const abort = new AbortController();
      const { tracker } = setup(detail(), () => { abort.abort(new Error('left')); throw abort.signal.reason; });
      await expect(tracker.fetch(NUMBER, '8000', { signal: abort.signal })).rejects.toThrow('left');
    });
  });
});
