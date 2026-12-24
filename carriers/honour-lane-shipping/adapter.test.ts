import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { viewerText } from '../../testing/viewerText.js';
import { adapter } from './adapter.js';
import { parseTracking } from './parser.js';
import numbers from './numbers.json' with { type: 'json' };

const fixture = (name: string) => readFileSync(new URL(`./fixtures/${name}.json`, import.meta.url), 'utf8');
const container = fixture('container');
const missing = fixture('missing');
const number = numbers.records[0]!.number;

it('uses the guest container search and keeps only its actual milestones', async () => {
  const fetcher = vi.fn<typeof fetch>().mockImplementation(async () => new Response(container));
  const tracker = adapter({ fetcher, recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });

  const result = await tracker.track({ number: `${number.slice(0, 4).toLowerCase()} ${number.slice(4)}` });
  expect(fetcher).toHaveBeenCalledExactlyOnceWith(
    `https://tracking.cargolane.net/stage-api/web/ebOrder/shipmentInfo?seaOrAir=S&paramType=ctn_no&paramNo=${number}`,
    expect.anything());
  expect(result).toMatchObject({
    status: 'in_transit', current_stage: 'in_transit', last_status_text: 'DISCHARGE',
    last_update_local: '2026-11-13T20:44:00',
  });
  expect(result.events).toHaveLength(7);
  expect(result.events?.[1]).toMatchObject({ provider_code: 'MF_PLD_ARRIVAL', local_time: '2026-11-12T09:58:00' });
  expect(result.events?.[5]).toMatchObject({ provider_code: 'TM_TK_FCTN_IN_PORT', stage: 'accepted' });
  expect(result.events?.[6]).not.toHaveProperty('stage');
  // Its estimates all stand beside milestones that happened.
  expect(result).not.toHaveProperty('planned_events');
});

it('keeps the expected time of a milestone still ahead as a planned step', () => {
  const reply = JSON.parse(container) as { data: { containerStatusDetail: Record<string, Record<string, unknown>[]> } };
  const ahead = ['MF_POD_ARRIVAL', 'MF_POD_DISCHARGE', 'MF_PLD_ARRIVAL'];
  for (const row of reply.data.containerStatusDetail[number]!) if (ahead.includes(String(row.statusCode))) row.statusTime = null;
  const result = parseTracking(JSON.stringify(reply), number);
  expect(result).toMatchObject({ status: 'in_transit', last_status_text: 'DEPART AT LOADING PORT', last_update_local: '2026-10-01T18:00:00' });
  expect(result.events).toHaveLength(4);
  expect(result.planned_events).toEqual(['PLACE OF DELIVERY ARRIVAL', 'Arrive At POD'].map(description => (
    { local_time: '2026-11-12T14:00:00', description, location: 'HOUSTON, BAY PORT CONTAINER TERMINAL' })));
  // Nothing is still to come once the empty container is back.
  Object.assign(reply.data.containerStatusDetail[number]!.find(row => row.statusTime)!, { statusCode: 'DS_TM_TK_ECTN_RETURN' });
  expect(parseTracking(JSON.stringify(reply), number)).not.toHaveProperty('planned_events');
});

it('keeps empty equipment return in the history without claiming cargo delivery', () => {
  const result = parseTracking(fixture('rail'), numbers.records[1]!.number);
  expect(result).toMatchObject({ status: 'in_transit', last_status_text: 'EMPTY RETURN' });
  expect(result.events?.[0]).not.toHaveProperty('stage');
  expect(result.events?.find(event => event.provider_code === 'DS_RAIL_POD_DEPARTURE')).toMatchObject({ stage: 'in_transit' });
});

describe('a bill for one container', () => {
  const invented = {
    consignee: ' SAMPLE  IMPORTS INC. ', consigneeDescription: '1 EXAMPLE ROAD', placeOfDestName: 'SAMPLE CITY, ZZ',
    allHblPlans: [{ placeOfDestName: 'USXYZ' }],
    cargoTrackingVos: [{ estimatedDeliveryDate: '2026-11-15 20:44:00', deliveredDate: null as string | null }],
  };
  const reply = (change: (data: typeof invented & Record<string, unknown[]>) => void = () => undefined, name = 'container') => {
    const body = JSON.parse(name === 'container' ? container : fixture(name)) as { data: Record<string, unknown> };
    Object.assign(body.data, structuredClone(invented));
    change(body.data as never);
    return parseTracking(JSON.stringify(body), numbers.records[name === 'container' ? 0 : 1]!.number);
  };

  it('reads who receives the cargo, the town and its country, and the day it is expected', () => {
    const result = reply();
    expect(result).toMatchObject({ status: 'in_transit', expected_delivery: '2026-11-15', receiver_name: 'SAMPLE IMPORTS INC.',
      receiver_address: 'SAMPLE CITY, ZZ', destination_country: 'US' });
    expect(viewerText(result)).not.toMatch(/SAMPLE|EXAMPLE/);
    expect(JSON.stringify(result)).not.toContain('EXAMPLE ROAD');
  });

  it('takes the delivery from the bill, as the history has no time for it', () => {
    const delivered = reply((data) => { data.cargoTrackingVos[0]!.deliveredDate = '2026-11-18 11:26:00'; });
    expect(delivered).toMatchObject({ status: 'delivered', current_stage: 'delivered', last_status_text: 'Delivered',
      last_update_local: '2026-11-18T11:26:00' });
    expect(delivered.events?.[0]).toEqual({ local_time: '2026-11-18T11:26:00', description: 'Delivered', provider_code: 'DS_DOOR_DELIVERY',
      stage: 'delivered', stage_source: 'carrier_map' });
    expect(delivered).not.toHaveProperty('expected_delivery');
    const returned = reply((data) => { data.cargoTrackingVos[0]!.deliveredDate = '2026-11-17 00:00:00'; }, 'rail');
    expect(returned).toMatchObject({ status: 'delivered', last_status_text: 'EMPTY RETURN' });
    expect(returned.events?.[1]).toMatchObject({ local_time: '2026-11-17', description: 'Delivered' });
    // An empty container that is back has no delivery ahead.
    expect(reply(undefined, 'rail')).not.toHaveProperty('expected_delivery');
  });

  it('reads none of it from a shipment of several bills or containers, and no name from a bill "to order"', () => {
    for (const change of [
      (data: Record<string, unknown[]>) => { data.allHblPlans!.push({ placeOfDestName: 'USXYZ' }); },
      (data: Record<string, unknown[]>) => { data.containerTabVos!.push({ ctnNo: 'ABCU0000000' }); },
    ]) {
      const result = reply(change);
      for (const field of ['receiver_name', 'receiver_address', 'destination_country', 'expected_delivery']) expect(result).not.toHaveProperty(field);
    }
    const open = reply((data) => { data.consignee = 'TO THE ORDER OF SAMPLE BANK'; });
    expect(open).not.toHaveProperty('receiver_name');
    expect(open.receiver_address).toBe('SAMPLE CITY, ZZ');
  });
});

it('distinguishes the empty lookup from an unbound history or a service error', () => {
  expect(() => parseTracking(missing, 'ABCU0000000')).toThrow(expect.objectContaining({ kind: 'not_found' }));
  expect(() => parseTracking(container, 'ABCU0000000')).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
  expect(() => parseTracking(missing.replace('true', 'false'), number)).toThrow(expect.objectContaining({ kind: 'schema' }));
});
