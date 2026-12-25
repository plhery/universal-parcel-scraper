import { describe, expect, it, vi } from 'vitest';
import { NotFoundError } from '../errors/index.js';
import type { CarrierResult } from './index.js';
import { lastParcelOut } from './parcels.js';

const parcel = (current_stage: string, last_update: string | null, last_update_local?: string) =>
  ({ status: 'unknown', current_stage, last_update, ...(last_update_local ? { last_update_local } : {}), events: [] }) as CarrierResult;

describe('lastParcelOut', () => {
  it('lets the first parcel still on its way stand for the shipment, and reads no further', async () => {
    const parcels: Record<string, CarrierResult> = {
      A: parcel('delivered', '2026-03-05T12:00:00+01:00'), B: parcel('in_transit', '2026-03-04T12:00:00+01:00'), C: parcel('delivered', '2026-03-05T13:00:00+01:00'),
    };
    const read = vi.fn(async (code: string) => parcels[code]!);
    expect(await lastParcelOut('Example', ['A', 'B', 'C'], read)).toBe(parcels.B);
    expect(read.mock.calls).toEqual([['A'], ['B']]);
  });

  it('calls the shipment delivered once every parcel is, at the last delivery, and names one sent back first', async () => {
    const early = parcel('delivered', '2026-03-05T12:00:00+01:00');
    const late = parcel('delivered', '2026-03-05T13:00:00+01:00');
    const back = parcel('returned', null, '2026-03-04T09:00:00');
    const of = (...parcels: CarrierResult[]) => lastParcelOut('Example', parcels.map((_, index) => String(index)), async (code) => parcels[Number(code)]!);
    expect(await of(early, late)).toBe(late);
    expect(await of(late, early)).toBe(late);
    expect(await of(early, back, late)).toBe(back);
    expect(await of(back, early)).toBe(back);
  });

  it('fails when a parcel cannot be read, and never calls the shipment unknown for one without scans', async () => {
    await expect(lastParcelOut('Example', ['A', 'B'], async (code) => {
      if (code === 'B') throw new NotFoundError('Example');
      return parcel('delivered', '2026-03-05T12:00:00+01:00');
    })).rejects.toMatchObject({ kind: 'indeterminate' });
    await expect(lastParcelOut('Example', ['A'], async () => { throw new Error('unread'); })).rejects.toThrow('unread');
    await expect(lastParcelOut('Example', [], async () => parcel('delivered', null))).rejects.toThrow(TypeError);
  });
});
