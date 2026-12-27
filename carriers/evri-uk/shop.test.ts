import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { activeRequirements } from '../../core/catalog/index.js';
import { EvriUkTracker } from './adapter.js';
import { EVRI_UK_MOBILE_API } from './mobile.js';
import { EVRI_UK_SHOPS, evriUkHours, evriUkPoint, evriUkPostcode } from './shop.js';

// Every identifier, name and address here is invented; the replies have the shape of Evri's own.
const POSTCODE = 'ZZ99ZZ';
const SHOP = { parcelShopId: 'S00000', description: 'Synthetic Shop', phoneNumber: 'PRIVATE_PHONE', locationType: 'ParcelShop', nodeType: 'PSHP',
  address: { line1: '1 Synthetic Road', line2: 'Synthetic Town', line3: null, line4: '.', postCode: 'ZZ1 1ZZ', countryCode: 'GB' },
  businessHours: [{ dayOfWeek: 'Mon', openTime: '09:00', closeTime: '17:30' }] };
const POINT = 'Synthetic Shop\n1 Synthetic Road, Synthetic Town, ZZ1 1ZZ';

let last = 0;
/** A parcel of its own for each case, since the process remembers what each one's postcode gave. */
function parcel({ rail = '4_SHOP', own = {}, shop = () => Response.json(SHOP) }: {
  rail?: string; own?: Record<string, unknown> | (() => Response); shop?: () => Response;
} = {}) {
  last += 1;
  const number = `H00000${String(last).padStart(10, '0')}`;
  const urn = `urn:parcel_id:barcode:date:123456:${number}:2026-01-03`;
  const reply = (fields: Record<string, unknown>) => {
    const payload = JSON.parse(readFileSync(new URL('./fixtures/history.json', import.meta.url), 'utf8'));
    const result = payload.results[0];
    result.trackingEvents[0].trackingStage.trackingStageCode = rail;
    Object.assign(result, { uniqueId: urn, parcelIdentifiers: [{ type: 'BARCODE', value: number }], recipient: { name: null, deliveryAddress: null }, ...fields });
    return Response.json(payload);
  };
  const asked: string[] = [];
  const fetcher = (async (target: string | URL) => {
    const url = new URL(String(target));
    if (String(url).startsWith(EVRI_UK_SHOPS)) { asked.push('shop'); return shop(); }
    if (url.pathname.includes('/reference/')) return Response.json({ parcelIdentifiers: [{ urn, redirectUrl: null }] });
    expect([url.origin + url.pathname, url.searchParams.get('uniqueIds')]).toEqual([`${EVRI_UK_MOBILE_API}/parcels/`, urn]);
    const postcode = url.searchParams.get('postcode');
    if (!postcode) return reply({ discriminator: 'REDACTED' });
    asked.push(postcode);
    if (typeof own === 'function') return own();
    return postcode === POSTCODE ? reply({ discriminator: 'FULL', ...own, recipient: { name: 'PRIVATE_NAME', deliveryAddress: null } }) : reply({ discriminator: 'REDACTED' });
  }) as typeof fetch;
  const read = (postcode?: string | null) => new EvriUkTracker({ fetcher }).fetch(number, { budgetMs: 15_000 }, postcode);
  return { asked, read };
}

describe('the ParcelShop or locker where an Evri UK parcel waits', () => {
  it('is named by the parcel\'s own shop id, once per wait', async () => {
    const { asked, read } = parcel({ own: { parcelShopId: 'S00000', parcelShopName: 'SYNTHETIC SHOP ZZ1 1ZZ' } });
    const without = await read();
    expect(without).toMatchObject({ current_stage: 'ready_for_pickup' });
    expect(without).not.toHaveProperty('pickup_point');
    expect(asked).toEqual([]);
    // The history stays the one anyone reads: only the point and its hours are added.
    expect(await read('zz9 9zz')).toEqual({ ...without, pickup_hours: expect.any(Object), pickup_point: POINT });
    expect(await read(POSTCODE)).toEqual({ ...without, pickup_hours: expect.any(Object), pickup_point: POINT });
    expect(asked).toEqual([POSTCODE, 'shop']);
  });

  it('is named whole for a parcel moved to a shop on its way', async () => {
    const { asked, read } = parcel({ own: { diversions: { current: { type: 'PARCELSHOP', description: 'Synthetic Shop', parcelShop: SHOP } } } });
    await expect(read(POSTCODE)).resolves.toMatchObject({ pickup_point: POINT });
    expect(asked).toEqual([POSTCODE]);
  });

  it('keeps the parcel\'s own name for a shop the finder no longer lists', async () => {
    for (const [parcelShopName, point] of [['SYNTHETIC - ZZ1 1ZZ', 'SYNTHETIC\nZZ1 1ZZ'], ['SYNTHETIC SHOP ZZ1 1ZZ', 'SYNTHETIC SHOP\nZZ1 1ZZ'], ['SYNTHETIC SHOP ZZ1', 'SYNTHETIC SHOP ZZ1']]) {
      const { read } = parcel({ own: { parcelShopId: 'S00000', parcelShopName }, shop: () => new Response(null, { status: 204 }) });
      await expect(read(POSTCODE)).resolves.toMatchObject({ pickup_point: point });
    }
  });

  it('tells a wrong postcode and does not ask it again, and never one that is not British', async () => {
    const { asked, read } = parcel({ own: { parcelShopId: 'S00000' } });
    const without = await read();
    for (let time = 0; time < 2; time += 1) expect(await read('ZZ1 1ZZ')).toEqual({ ...without, dpd_postcode_verified: false });
    for (const other of ['10115', '', null]) expect(await read(other)).toEqual(without);
    expect(asked).toEqual(['ZZ11ZZ']);
    await expect(read(POSTCODE)).resolves.toMatchObject({ pickup_point: POINT });
  });

  it('is asked only while the parcel waits', async () => {
    for (const rail of ['3', '4_COURIER', '5_COURIER', '5_SHOP']) {
      const { asked, read } = parcel({ rail, own: { parcelShopId: 'S00000' } });
      expect(await read(POSTCODE)).not.toHaveProperty('pickup_point');
      expect(asked).toEqual([]);
    }
    const locker = parcel({ rail: '4_LOCKER', own: { parcelShopId: 'S00000' } });
    await expect(locker.read(POSTCODE)).resolves.toMatchObject({ pickup_point: POINT });
  });

  it('never costs the history: a refusal, a malformed reply or another parcel leaves it without the point', async () => {
    const replies: Record<string, () => Response> = {
      refused: () => new Response('', { status: 403 }), limited: () => new Response('', { status: 429 }), broken: () => new Response('<html>'),
      empty: () => Response.json({ results: [], failures: [] }), other: () => Response.json({ results: [{ uniqueId: 'urn:other', discriminator: 'FULL' }], failures: [] }),
    };
    for (const reply of Object.values(replies)) {
      const own = parcel({ own: reply });
      expect(await own.read(POSTCODE)).toEqual(await own.read());
      const shop = parcel({ own: { parcelShopId: 'S00000' }, shop: reply });
      expect(await shop.read(POSTCODE)).toEqual(await shop.read());
    }
  });

  it('leaves a parcel whose own reply names no shop', async () => {
    const { asked, read } = parcel();
    const without = await read();
    expect(await read(POSTCODE)).toEqual(without);
    expect(await read(POSTCODE)).toEqual(without);
    expect(asked).toEqual([POSTCODE]);
  });

  it('tells when the shop is open, from either reply and again from memory', async () => {
    const day = [['09:00', '17:30']];
    const hours = { time_zone: 'Europe/London', read_at: expect.any(String), week: [day, null, null, null, null, null, null] };
    for (const own of [{ parcelShopId: 'S00000' }, { diversions: { current: { type: 'PARCELSHOP', parcelShop: SHOP } } }]) {
      const { read } = parcel({ own });
      for (let time = 0; time < 2; time += 1) await expect(read(POSTCODE)).resolves.toMatchObject({ pickup_point: POINT, pickup_hours: hours });
      expect(await read()).not.toHaveProperty('pickup_hours');
    }
    // The shop's latest reply counts, one without hours too.
    const { read } = parcel({ own: { parcelShopId: 'S00000' }, shop: () => Response.json({ ...SHOP, businessHours: [] }) });
    expect(await read(POSTCODE)).toMatchObject({ pickup_point: POINT });
    expect(await read(POSTCODE)).not.toHaveProperty('pickup_hours');
  });

  it('tells no hours of a shop and a locker with one name and address', async () => {
    const address = { ...SHOP.address, line1: '2 Synthetic Road' };
    const at = (more: object) => parcel({ own: { parcelShopId: 'S00001' }, shop: () => Response.json({ ...SHOP, address, parcelShopId: 'S00001', ...more }) });
    const first = at({});
    for (let time = 0; time < 2; time += 1) expect(await first.read(POSTCODE)).toHaveProperty('pickup_hours');
    expect(await at({}).read(POSTCODE)).toHaveProperty('pickup_hours');
    const locker = parcel({ rail: '4_LOCKER', own: { parcelShopId: 'S00002' }, shop: () => Response.json({ ...SHOP, address, parcelShopId: 'S00002',
      businessHours: [{ dayOfWeek: 'Mon', openTime: '00:00', closeTime: '23:59' }] }) });
    expect(await locker.read(POSTCODE)).toMatchObject({ pickup_point: 'Synthetic Shop\n2 Synthetic Road, Synthetic Town, ZZ1 1ZZ' });
    for (const { read } of [locker, first, at({})]) expect(await read(POSTCODE)).not.toHaveProperty('pickup_hours');
    // A shop named whole without its id could be either of two.
    const whole = parcel({ own: { diversions: { current: { type: 'PARCELSHOP', parcelShop: { ...SHOP, parcelShopId: undefined, address: { ...SHOP.address, line1: '3 Synthetic Road' } } } } } });
    const answer = await whole.read(POSTCODE);
    expect(answer).toMatchObject({ pickup_point: 'Synthetic Shop\n3 Synthetic Road, Synthetic Town, ZZ1 1ZZ' });
    expect(answer).not.toHaveProperty('pickup_hours');
  });

  it('reads a break, a night and a whole day, and leaves out what it cannot read', () => {
    const open = (dayOfWeek: string, openTime: unknown, closeTime: unknown) => ({ dayOfWeek, openTime, closeTime });
    expect(evriUkHours({ businessHours: [open('Mon', '14:00', '18:00'), open('Mon', '09:00', '12:30'), open('Tue', '05:00', '00:00'), open('Wed', '00:00', '23:59'),
      open('Thu', '18:00', '09:00'), open('Fri', null, null), open('Someday', '09:00', '17:00'), null] })?.week)
      .toEqual([[['09:00', '12:30'], ['14:00', '18:00']], [['05:00', '24:00']], [['00:00', '24:00']], null, null, null, null]);
    for (const businessHours of [undefined, [], 'PRIVATE', [open('Sun', '00:00', '00:00')]]) expect(evriUkHours({ businessHours })).toBeNull();
  });

  it('gives no phone, and no point without an address', () => {
    expect(evriUkPoint(SHOP)).toBe(POINT);
    expect(evriUkPoint({ description: 'Synthetic Shop', address: null })).toBe('');
    expect(['sw1a 1aa', 'M1 1AE', 'EC1R4SQ', '10115', null].map(evriUkPostcode)).toEqual(['SW1A1AA', 'M11AE', 'EC1R4SQ', null, null]);
  });

  it('takes the delivery postcode as an input that shows more', () => {
    expect(activeRequirements('evri-uk', 'H000000000000001')).toMatchObject([{ field: 'postcode', optional: true, showsMore: true, validator: 'internationalPostcode' }]);
  });
});
