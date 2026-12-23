import { describe, expect, it } from 'vitest';
import type { CarrierResult } from '../../core/result/index.js';
import { withVintedGoDrop } from './hubDrop.js';

const event = (time: string, stage: string, description: string) => ({ time, stage, stage_source: 'wording:provider', description });
const HANDED = event('2026-03-04T17:15:00Z', 'accepted', 'The parcel was handed over to GLS');
const CENTRE = event('2026-03-08T01:01:00Z', 'in_transit', 'The parcel has reached the parcel center');
const ROUND = event('2026-03-11T06:01:00Z', 'out_for_delivery', 'The parcel is expected to be delivered during the day');
const DROPPED = event('2026-03-11T11:00:00Z', 'delivered', 'The parcel has been delivered / dropped off');
const COPY = event('2026-03-12T00:00:00Z', 'delivered', 'The parcel has been delivered');
const history = (...events: CarrierResult['events'] & object): CarrierResult => ({ status: 'delivered', current_stage: 'delivered',
  current_stage_source: 'wording:provider', delivered_at: events[0]!.time!, events });

describe('withVintedGoDrop', () => {
  it("reads GLS's drop at Vinted Go's hub as on the way", () => {
    const result = withVintedGoDrop(history(COPY, DROPPED, CENTRE, HANDED), 'vinted-go');
    expect(result).toMatchObject({ status: 'in_transit', current_stage: 'in_transit', current_stage_source: 'carrier_map' });
    expect(result.delivered_at).toBeUndefined();
    expect(result.events!.map(({ stage }) => stage)).toEqual(['in_transit', 'in_transit', 'in_transit', 'accepted']);
  });

  it('keeps a delivery after a round, and one of another carrier or of a parcel filed elsewhere', () => {
    const round = history(DROPPED, ROUND, CENTRE, HANDED);
    expect(withVintedGoDrop(round, 'vinted-go')).toEqual(round);
    const drop = history(DROPPED, CENTRE, HANDED);
    for (const carrier of ['gls-de', null, undefined]) expect(withVintedGoDrop(drop, carrier)).toBe(drop);
    const other = history(DROPPED, CENTRE);
    expect(withVintedGoDrop(other, 'vinted-go')).toBe(other);
  });
});
