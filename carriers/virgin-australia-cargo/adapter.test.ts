import { expect, it, vi } from 'vitest';
import { carrierIdFromName } from '../../core/catalog/hints.js';
import { detectCarrierMatch } from '../../core/detection/index.js';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { dateLocalClocks } from '../../places/index.js';
import { adapter } from './adapter.js';

// A made-up waybill whose serial passes the check digit, with a made-up route in the portal's own reply shape.
const WAYBILL = '79599999992';
const token = 'an-opaque-guest-session-token-as-the-portal-gives';
const login = JSON.stringify({ data: { loginAsAnonymousUser: { security: { id_token: token, exp: 1 } } } });
const tracker = (fetcher: typeof fetch) => adapter({ fetcher, recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });
const flight = (number: string | null) => ({ flight_carrier_code: number && 'VA', flight_number: number, flight_date: number && '2026-03-10' });
const row = (event: string, airport: string, time: string, number: string | null = '0801', pieces = 4) =>
  ({ event, pieces, airport_code: airport, event_time: `${time.slice(0, 2)} Mar 2026, ${time.slice(3)}`, flight: flight(number) });

/** Brisbane to Darwin through Melbourne, booked and rebooked by the airline's office in Sydney. */
const MOVING = [
  row('BKD', 'SYD', '10 13:32:10', '0802'), row('BKD', 'SYD', '10 13:32:10'),
  row('DEP', 'MEL', '10 13:20:00', '0802'),
  row('RCF', 'MEL', '10 11:40:12'), row('ARR', 'MEL', '10 11:02:00'), row('ARR', 'MEL', '10 10:51:00'),
  row('DEP', 'BNE', '10 07:30:00'), row('MAN', 'BNE', '10 06:10:09'), row('PRE', 'BNE', '10 06:01:44'),
  row('RCS', 'BNE', '10 05:02:03', null), row('FOH', 'BNE', '10 05:02:02', null), row('EXE', 'BNE', '10 05:01:58', null),
  row('BKD', 'SYD', '04 16:02:33', '0802'), row('BKD', 'SYD', '04 16:02:33'),
];
const DELIVERED = [
  row('DLV', 'DRW', '11 08:15:00', '0802'), row('NFD', 'DRW', '10 17:20:41', '0802'), row('RCF', 'DRW', '10 17:20:41', '0802'),
  row('ARR', 'DRW', '10 16:31:00', '0802'), ...MOVING,
];
const answer = (items: object[], done: boolean) => vi.fn<typeof fetch>()
  .mockResolvedValueOnce(new Response(login))
  .mockImplementation(async (_url, init) => new Response(JSON.stringify({
    data: String(init?.body).includes('GetShipmentsByAwbs(')
      ? { GetShipmentsByAwbs: [{ awb_number: WAYBILL, pieces: 4, origin_airport_code: 'BNE', destination_airport_code: 'DRW', milestones: [{ milestone: 'DELIVERED', status: done ? 'done' : 'to do' }] }] }
      : { GetShipmentActivityByAwb: { items } },
  })));

it('takes the airline’s names and claims no shape, since every airline’s waybills share it', () => {
  for (const name of ['Virgin Australia Cargo', '维珍澳大利亚航空']) expect(carrierIdFromName(name), name).toBe('virgin-australia-cargo');
  expect(detectCarrierMatch(WAYBILL).candidates ?? []).not.toContain('virgin-australia-cargo');
});

it('opens a guest session on Virgin Australia’s portal and reads a waybill to its delivery', async () => {
  const fetcher = answer(DELIVERED, true);
  const result = await tracker(fetcher).track({ number: '795-9999 9992' });
  expect(fetcher).toHaveBeenCalledTimes(3);
  const [url, signIn] = fetcher.mock.calls[0]!;
  expect(String(url)).toBe('https://va-icargo-nextgen.ibsplc.aero/portalgateway/graphql');
  expect(new Headers(signIn?.headers).get('Origin')).toBe('https://va-icargo-nextgen.ibsplc.aero');
  for (const [, request] of fetcher.mock.calls.slice(1)) {
    expect(new Headers(request?.headers).get('Authorization')).toBe(`Bearer ${token}`);
    expect(String(request?.body)).toContain(WAYBILL);
  }
  expect(result).toMatchObject({ status: 'delivered', current_stage: 'delivered', last_status_text: 'Delivered from VA0802', last_update_local: '2026-03-11T08:15:00' });
  expect(result.events!.slice(1, 4)).toMatchObject([
    { description: 'Consignee notified for VA0802', location: 'DRW', stage: 'ready_for_pickup' },
    { description: 'Broken down from VA0802', stage: 'in_transit' },
    { description: 'Arrived on VA0802', local_time: '2026-03-10T16:31:00' },
  ]);
});

it('gives a booking made at the airline’s office no place, on that office’s clock', async () => {
  const result = dateLocalClocks('virgin-australia-cargo', await tracker(answer(MOVING, false)).track({ number: WAYBILL }));
  const [rebooked, departed] = result.events!;
  expect(rebooked).toMatchObject({ description: 'Booked for VA0802, VA0801', local_time: '2026-03-10T13:32:10', time: '2026-03-10T13:32:10+11:00' });
  expect(rebooked).not.toHaveProperty('location');
  expect(rebooked).not.toHaveProperty('stage');
  expect(departed).toMatchObject({ description: 'Departed on VA0802', location: 'MEL', stage: 'in_transit' });
  // Brisbane keeps no summer time, an hour behind the office that booked the goods from Sydney.
  expect(result.events!.at(-2)).toMatchObject({ description: 'Executed', location: 'BNE', time: '2026-03-10T05:01:58+10:00' });
  expect(result.events!.at(-1)).toMatchObject({ stage: 'registered', time: '2026-03-04T16:02:33+11:00' });
  expect(result.events!.at(-1)).not.toHaveProperty('location');
  expect(result).toMatchObject({ status: 'in_transit', current_stage: 'in_transit', last_update: '2026-03-10T13:32:10+11:00' });
  const [, , , , , , left, ...before] = MOVING;
  await expect(tracker(answer([row('BKD', 'SYD', '10 08:31:10'), left!, ...before], false)).track({ number: WAYBILL }))
    .resolves.toMatchObject({ last_status_text: 'Booked for VA0801', last_update: '2026-03-10T08:31:10+11:00' });
});

it('reads an empty answer as not found, and sends nothing for another airline’s prefix or a failed check digit', async () => {
  const empty = vi.fn<typeof fetch>().mockResolvedValueOnce(new Response(login)).mockImplementation(async (_url, init) =>
    new Response(JSON.stringify({ data: String(init?.body).includes('GetShipmentsByAwbs(') ? { GetShipmentsByAwbs: [] } : { GetShipmentActivityByAwb: { items: [] } } })));
  await expect(tracker(empty).track({ number: WAYBILL })).rejects.toMatchObject({ kind: 'not_found' });
  const fetcher = vi.fn<typeof fetch>();
  for (const number of ['603-99999992', '795-99999993']) {
    await expect(tracker(fetcher).track({ number }), number).rejects.toMatchObject({ kind: 'invalid_input' });
  }
  expect(fetcher).not.toHaveBeenCalled();
});
