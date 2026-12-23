import { describe, expect, it } from 'vitest';
import type { CarrierEvent } from '../../core/result/index.js';
import { readDhlRoundLoading } from './loading.js';

const LOADING = 'Loaded to movement / tour vehicle';
const CENTRE = 'The shipment has been processed in the destination parcel center';
const row = (local_time: string, description: string, stage = 'in_transit'): CarrierEvent => ({ local_time, description, stage, stage_source: 'carrier_map' });
const stages = (...events: CarrierEvent[]) => {
  const changed = readDhlRoundLoading(events);
  expect([...changed].every((event) => event.stage === 'out_for_delivery')).toBe(true);
  return events.map(({ stage }) => stage);
};

describe('DHL’s loading of a vehicle, as other trackers copy it', () => {
  it('is the delivery round’s after the depot’s arrival, a round under way, or the destination’s sort or unloading an hour before', () => {
    expect(stages(row('2026-03-26T07:59:07', LOADING), row('2026-03-26T07:41:00', 'Movement / tour vehicle arrived'))).toEqual(['out_for_delivery', 'in_transit']);
    expect(stages(row('2026-03-26T07:59:07', LOADING), row('2026-03-26T07:51:00', 'The shipment has been loaded onto the delivery vehicle.', 'out_for_delivery')))
      .toEqual(['out_for_delivery', 'out_for_delivery']);
    // Some trackers write the rows in lower case, or give the instant instead of the wall clock.
    expect(stages(row('2026-03-26T07:59:07', LOADING.toLowerCase()), row('2026-03-26T01:48:02', CENTRE.toLowerCase()))).toEqual(['out_for_delivery', 'in_transit']);
    expect(stages({ time: '2026-03-26T07:59:07+01:00', description: LOADING, stage: 'in_transit' },
      { time: '2026-03-26T02:48:02+01:00', description: 'Unloaded from movement / tour vehicle', stage: 'in_transit' })).toEqual(['out_for_delivery', 'in_transit']);
  });

  it('is a trunk run’s after the parcel centre of origin, and within the hour of a parcel centre’s sort', () => {
    expect(stages(row('2026-03-25T22:10:00', LOADING), row('2026-03-25T18:02:00', 'The shipment has been processed in the parcel center of origin')))
      .toEqual(['in_transit', 'in_transit']);
    // On its way out of the sort, at its second or minutes later: DHL's English also names the export centre the destination's.
    expect(stages(row('2026-03-25T20:21:00', LOADING), row('2026-03-25T20:21:00', CENTRE), row('2026-03-25T02:15:11', LOADING))).toEqual(['in_transit', 'in_transit', 'in_transit']);
    expect(stages(row('2026-03-25T20:39:00', LOADING), row('2026-03-25T20:21:00', CENTRE))).toEqual(['in_transit', 'in_transit']);
    expect(stages(row('2026-03-25T20:39:00', LOADING))).toEqual(['in_transit']);
    // A loading its map gives another stage, as on the way back, keeps it.
    expect(stages(row('2026-03-26T07:59:07', LOADING, 'exception'), row('2026-03-26T01:48:02', CENTRE))).toEqual(['exception', 'in_transit']);
  });
});
