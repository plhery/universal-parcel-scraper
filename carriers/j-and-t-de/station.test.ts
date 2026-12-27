import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { activeRequirements } from '../../core/catalog/index.js';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { J_AND_T_APP_ID, J_AND_T_SIGNING_KEY } from '../j-and-t-au/official.js';
import { adapter, J_AND_T_DE_API } from './adapter.js';
import { J_AND_T_DE_STATION, J_AND_T_DE_VERIFY, jAndTDeHours, jAndTDePoint, jAndTDePostcode } from './station.js';

// Every waybill, name and address here is invented; the replies have the fields the tracking page reads.
const POSTCODE = '99999';
const STATION = { stationName: 'Synthetischer Kiosk', province: 'Musterland', city: 'Musterstadt', area: null, detailAddr: 'Musterweg 1, 00000 Musterstadt',
  businessDate: '1,2,3,4,5,6', businessTime: '09:00-18:00', satBusinessTime: '10:00-14:00', phone: 'PRIVATE_PHONE' };
const POINT = 'Synthetischer Kiosk\nMusterweg 1, 00000 Musterstadt, Musterland';
const HOURS = { time_zone: 'Europe/Berlin', read_at: expect.any(String), week: [...Array<unknown>(5).fill([['09:00', '18:00']]), [['10:00', '14:00']], null] };
const WAITING = 'Your parcel has been delivered to the pickup point. Please check your email for details';
const VERIFIED = { code: 1, data: { verified: true, accessToken: 'synthetic-token', remainTimes: 5, locked: false } };
const WRONG = { code: 1, data: { verified: false, remainTimes: 4, locked: false } };

type Answer = () => Response;
const json = (body: unknown): Answer => () => Response.json(body);

let last = 0;
/** A waybill of its own for each case, since the process remembers what each one's postcode gave. */
function parcel({ scan = WAITING, verify = json(VERIFIED), station = json({ code: 1, data: STATION }) }: { scan?: string; verify?: Answer; station?: Answer } = {}) {
  last += 1;
  const number = `JTDE12${String(last).padStart(10, '0')}`;
  const asked: { url: string; body: Record<string, unknown>; init: RequestInit }[] = [];
  const fetcher = (async (target: string | URL, init: RequestInit) => {
    const url = String(target);
    if (url === J_AND_T_DE_API) {
      const reply = JSON.parse(readFileSync(new URL('./fixtures/delivered.json', import.meta.url), 'utf8').replace(/JTDE\d{12}/g, number));
      const [answer] = reply.data;
      const rows = answer.details as Record<string, unknown>[];
      const newest = rows.reduce((a, b) => (String(a.scanTime) > String(b.scanTime) ? a : b));
      for (const key of Object.keys(newest)) if (typeof newest[key] === 'string' && /delivery type/.test(newest[key])) newest[key] = scan;
      return Response.json(reply);
    }
    asked.push({ url, init, body: JSON.parse(String(init.body)) });
    return url === J_AND_T_DE_VERIFY ? verify() : station();
  }) as typeof fetch;
  const carrier = adapter({ fetcher, recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });
  const read = (postcode?: string | null, language?: string) => carrier.track({ number, postcode, language }, { budgetMs: 15_000 });
  return { number, asked, read };
}

describe('the pickup point where a J&T Express Germany parcel waits', () => {
  afterEach(() => { vi.useRealTimers(); });

  it('is named once per wait, by the token the postcode gives', async () => {
    const { number, asked, read } = parcel();
    const without = await read();
    expect(without).toMatchObject({ current_stage: 'ready_for_pickup' });
    expect(without).not.toHaveProperty('pickup_point');
    expect(asked).toEqual([]);
    expect(await read(` ${POSTCODE} `)).toEqual({ ...without, pickup_point: POINT, pickup_hours: HOURS });
    expect(await read(POSTCODE)).toEqual({ ...without, pickup_point: POINT, pickup_hours: HOURS });
    expect(await read(POSTCODE, 'de')).toMatchObject({ pickup_point: POINT });
    expect(asked.map(({ url, body }) => [url, body])).toEqual([
      [J_AND_T_DE_VERIFY, { langType: 'EN', postCode: POSTCODE, waybillNo: number }],
      [J_AND_T_DE_STATION, { accessToken: 'synthetic-token', langType: 'EN', waybillNo: number }],
    ]);
    const { init } = asked[0]!;
    const headers = init.headers as Record<string, string>;
    expect(headers).toMatchObject({ country: 'DE', langType: 'EN', timezone: 'GMT+0000' });
    const signed = `${J_AND_T_APP_ID}${headers.timestamp}${headers.nonce}{"langType":"EN","postCode":"${POSTCODE}","waybillNo":"${number}"}${J_AND_T_SIGNING_KEY}`;
    expect(headers.sign).toBe(createHash('md5').update(signed).digest('hex').toUpperCase());
  });

  it('tells a wrong postcode and does not ask it again, since J&T locks a waybill after a few', async () => {
    const { asked, read } = parcel({ verify: json(WRONG) });
    const without = await read();
    for (let time = 0; time < 3; time += 1) expect(await read('11111')).toEqual({ ...without, dpd_postcode_verified: false });
    for (const other of ['1111', 'SW1A 1AA', '', null]) expect(await read(other)).toEqual(without);
    expect(asked).toHaveLength(1);
    expect(await read('22222')).toEqual({ ...without, dpd_postcode_verified: false });
    expect(asked).toHaveLength(2);
  });

  it('leaves a locked waybill alone for as long as J&T says', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    // Locked already: J&T did not check the postcode, which may be the right one.
    let reply: unknown = { code: 1350200271, data: { lockRemainSeconds: 600 } };
    const { asked, read } = parcel({ verify: () => Response.json(reply) });
    const without = await read(POSTCODE);
    expect(without).not.toHaveProperty('pickup_point');
    reply = VERIFIED;
    vi.setSystemTime(Date.now() + 599_000);
    expect(await read(POSTCODE)).toEqual(without);
    expect(asked).toHaveLength(1);
    vi.setSystemTime(Date.now() + 2_000);
    await expect(read(POSTCODE)).resolves.toMatchObject({ pickup_point: POINT });

    // Locked by this postcode: it was wrong, and another one waits too.
    const wrong = parcel({ verify: json({ code: 1, data: { verified: false, remainTimes: 0, locked: true } }) });
    await wrong.read('11111');
    await wrong.read(POSTCODE);
    expect(wrong.asked).toHaveLength(1);
    vi.setSystemTime(Date.now() + 301_000);
    await wrong.read('11111');
    expect(wrong.asked).toHaveLength(1);
    await wrong.read(POSTCODE);
    expect(wrong.asked).toHaveLength(2);
  });

  it('is asked only while the parcel waits', async () => {
    for (const scan of ['The package has been picked up by the recipient at the pickup station.', 'The shipment has been returned',
      'Your package has been successfully delivered. The delivery type is【Pickup point】.']) {
      const { asked, read } = parcel({ scan });
      expect(await read(POSTCODE)).not.toHaveProperty('pickup_point');
      expect(asked).toEqual([]);
    }
  });

  it('never costs the history: a refusal, a malformed reply or another waybill leaves it without the point', async () => {
    const replies: Answer[] = [
      () => new Response('', { status: 403 }), () => new Response('', { status: 429 }), () => new Response('<html>Just a moment'),
      json([]), json({ code: 1, data: null }), json({ code: 1, data: { verified: 'yes' } }), json({ code: 1350200277, msg: 'expired' }),
      () => { throw new TypeError('fetch failed'); },
    ];
    for (const reply of [...replies, json({ code: 1, data: { verified: true, accessToken: ' ' } })]) {
      const { read } = parcel({ verify: reply });
      expect(await read(POSTCODE)).toEqual(await read());
    }
    for (const reply of [...replies.filter((_reply, index) => index !== 5), json({ code: 1, data: { ...STATION, waybillNo: 'JTDE999999999999' } }),
      json({ code: 1, data: { stationName: 'Synthetischer Kiosk' } })]) {
      const { read } = parcel({ station: reply });
      expect(await read(POSTCODE)).toEqual(await read());
    }
  });

  it('rests a waybill J&T has no pickup point for', async () => {
    const { asked, read } = parcel({ verify: json({ code: 1350200278, msg: 'No pickup point information' }) });
    await read(POSTCODE);
    await read(POSTCODE);
    expect(asked).toHaveLength(1);
  });

  it('reads the hours of the days the reply lists, and leaves out a text it cannot read', () => {
    const week = (station: object) => jAndTDeHours({ ...STATION, ...station })?.week;
    const day = [['09:00', '18:00']];
    expect(week({ businessDate: '1, 3', businessTime: '09:00-12:30, 14:00-18:00', satBusinessTime: null, sunBusinessTime: '10:00 - 12:00' }))
      .toEqual([[['09:00', '12:30'], ['14:00', '18:00']], null, [['09:00', '12:30'], ['14:00', '18:00']], null, null, null, [['10:00', '12:00']]]);
    expect(week({ satBusinessTime: 'nach Vereinbarung' })).toEqual([day, day, day, day, day, null, null]);
    // Hours for no named weekday, and none at all.
    expect(week({ businessDate: null })).toEqual([null, null, null, null, null, [['10:00', '14:00']], null]);
    expect(jAndTDeHours({ stationName: 'Kiosk', businessDate: '1,2', businessTime: '18:00-09:00' })).toBeNull();
  });

  it('gives a point without hours the reply does not hold', async () => {
    const { read } = parcel({ station: json({ code: 1, data: { ...STATION, stationName: 'Ohne Zeiten', businessTime: null, satBusinessTime: null } }) });
    const result = await read(POSTCODE);
    expect(result.pickup_point).toMatch(/^Ohne Zeiten\n/);
    expect(result).not.toHaveProperty('pickup_hours');
  });

  it('writes the name and the address without the hours, and each part once', () => {
    expect(jAndTDePoint(STATION)).toBe(POINT);
    expect(jAndTDePoint({ stationName: 'Kiosk', detailAddr: 'Ulmer Straße 5', area: 'Ulm', city: 'Ulm', province: 'Baden-Württemberg' }))
      .toBe('Kiosk\nUlmer Straße 5, Ulm, Baden-Württemberg');
    expect(jAndTDePoint({ stationName: 'Kiosk' })).toBe('');
    expect(['10115', ' 10115 ', '1011', '10115-1', null].map(jAndTDePostcode)).toEqual(['10115', '10115', null, null, null]);
  });

  it('takes the delivery postcode as an input that shows more', () => {
    expect(activeRequirements('j-and-t-de', 'JTDE123450789013')).toMatchObject([{ field: 'postcode', optional: true, showsMore: true, validator: 'germanyPostcode' }]);
  });
});
