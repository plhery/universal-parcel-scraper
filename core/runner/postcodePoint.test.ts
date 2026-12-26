import { afterEach, describe, expect, it, vi } from 'vitest';
import type { CarrierResult } from '../result/index.js';
import { type AdapterHold, keepAdapterHolds, resetAdapterHolds } from './holds.js';
import { PostcodePoints, type PointAnswer } from './postcodePoint.js';

const waiting = (since = '2026-03-02T10:00:00Z'): CarrierResult => ({
  status: 'in_transit', current_stage: 'ready_for_pickup', last_status_text: 'Ready', last_update: '2026-03-03T10:00:00Z',
  events: [
    { time: '2026-03-03T10:00:00Z', description: 'Reminder', stage: 'ready_for_pickup' },
    { time: since, description: 'At the shop', stage: 'ready_for_pickup' },
    { time: '2026-03-01T10:00:00Z', description: 'On its way', stage: 'in_transit' },
  ],
});
const SHOP = 'SYNTHETIC SHOP\n1 SYNTHETIC STREET';

function parcel(answer: PointAnswer | (() => Promise<PointAnswer>), points = new PostcodePoints()) {
  const ask = vi.fn<(postcode: string, timeoutMs: number) => Promise<PointAnswer>>(async () => (typeof answer === 'function' ? answer() : answer));
  const read = (options: { result?: CarrierResult; number?: string; postcode?: string | null; remainingMs?: number; signal?: AbortSignal } = {}) => {
    const { result = waiting(), number = 'TEST0001', postcode = '10115', remainingMs = 15_000, signal } = options;
    return points.add(result, { number, postcode, remainingMs, signal }, ask);
  };
  return { ask, read };
}

afterEach(() => vi.useRealTimers());

describe('a pickup point given for the delivery postcode', () => {
  it('is asked once while the parcel waits there, for the same postcode', async () => {
    const { ask, read } = parcel({ point: SHOP });
    await expect(read()).resolves.toEqual({ ...waiting(), pickup_point: SHOP });
    await expect(read()).resolves.toMatchObject({ pickup_point: SHOP });
    expect(ask).toHaveBeenCalledTimes(1);
    // Another reader's postcode, another point and another parcel are questions of their own.
    await read({ postcode: '20095' });
    await read({ result: waiting('2026-03-03T08:00:00Z') });
    await read({ number: 'TEST0002' });
    expect(ask).toHaveBeenCalledTimes(4);
  });

  it('is asked only for a parcel that waits, with a postcode and time left', async () => {
    const { ask, read } = parcel({ point: SHOP });
    for (const stage of ['in_transit', 'out_for_delivery', 'delivered', 'returned']) {
      const result = { ...waiting(), current_stage: stage } as CarrierResult;
      expect(await read({ result })).toBe(result);
    }
    const named = { ...waiting(), pickup_point: 'NAMED BY A SCAN' };
    expect(await read({ result: named })).toBe(named);
    for (const options of [{ postcode: null }, { postcode: '' }, { remainingMs: 900 }]) {
      const result = waiting();
      expect(await read({ result, ...options })).toBe(result);
    }
    expect(ask).not.toHaveBeenCalled();
    await read({ remainingMs: 3_000 });
    expect(ask).toHaveBeenLastCalledWith('10115', 2_500);
  });

  it('keeps the history, tells a refused postcode and does not ask it again', async () => {
    const { ask, read } = parcel({ refused: true });
    const result = waiting();
    expect(await read({ result })).toEqual({ ...result, dpd_postcode_verified: false });
    expect(await read({ result })).toEqual({ ...result, dpd_postcode_verified: false });
    expect(ask).toHaveBeenCalledTimes(1);
    await read({ postcode: '20095' });
    expect(ask).toHaveBeenCalledTimes(2);
  });

  it('leaves a parcel alone for as long as the carrier says', async () => {
    vi.useFakeTimers({ now: Date.parse('2026-03-03T12:00:00Z') });
    const { ask, read } = parcel({ restMs: 300_000 });
    const result = waiting();
    expect(await read({ result })).toBe(result);
    expect(await read({ result, postcode: '20095' })).toBe(result);
    expect(ask).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(300_001);
    await read({ result });
    expect(ask).toHaveBeenCalledTimes(2);
  });

  it('keeps the history when the reads fail, and asks again at the next lookup', async () => {
    const { ask, read } = parcel(async () => { throw new Error('refused'); });
    const result = waiting();
    expect(await read({ result })).toBe(result);
    expect(await read({ result })).toBe(result);
    expect(ask).toHaveBeenCalledTimes(2);
  });

  it('ends with the caller\'s own cancellation', async () => {
    const caller = new AbortController();
    const { read } = parcel(async () => { caller.abort(new Error('caller left')); throw new Error('aborted'); });
    await expect(read({ signal: caller.signal })).rejects.toThrow('caller left');
  });

  it('holds the last twenty refused postcodes of a parcel', async () => {
    const { ask, read } = parcel({ refused: true });
    for (let index = 0; index <= 20; index += 1) await read({ postcode: String(10_000 + index) });
    await read({ postcode: '10020' });
    expect(ask).toHaveBeenCalledTimes(21);
    await read({ postcode: '10000' });
    expect(ask).toHaveBeenCalledTimes(22);
  });

  it('forgets the parcels asked longest ago', async () => {
    const { ask, read } = parcel({ point: SHOP });
    for (let index = 0; index <= 500; index += 1) await read({ number: `TEST${index}` });
    await read({ number: 'TEST500' });
    expect(ask).toHaveBeenCalledTimes(501);
    await read({ number: 'TEST0' });
    expect(ask).toHaveBeenCalledTimes(502);
  });

  it('takes the time a carrier\'s own reads need', async () => {
    const { ask, read } = parcel({ point: SHOP }, new PostcodePoints({ timeoutMs: 25_000 }));
    await read({ remainingMs: 60_000 });
    expect(ask).toHaveBeenLastCalledWith('10115', 25_000);
  });

  it('saves a named carrier\'s answers to the host\'s holds, without the number or the postcode, and takes them up after a restart', async () => {
    const saved: AdapterHold[] = [];
    await keepAdapterHolds({ load: async () => [], save: async (hold) => { saved.push(hold); } });
    try {
      const { read } = parcel({ point: SHOP }, new PostcodePoints({ carrier: 'example' }));
      await read({ number: 'KEPT0001' });
      const refusing = parcel({ refused: true, restMs: 1_000 }, new PostcodePoints({ carrier: 'example' }));
      await refusing.read({ number: 'KEPT0002' });
      // A read that says nothing is not worth a save.
      await parcel({}, new PostcodePoints({ carrier: 'example' })).read({ number: 'KEPT0003' });
      expect(saved).toHaveLength(2);
      expect(saved.every(({ key }) => /^postcode-point\/example [\w-]{24}$/.test(key))).toBe(true);
      expect(JSON.stringify(saved)).not.toMatch(/KEPT|10115/);
      // Another process: the same answers under another carrier's name.
      const renamed = saved.map((hold) => ({ ...hold, key: hold.key.replace('example', 'restarted') }));
      await keepAdapterHolds({ load: async () => [...renamed, { key: 'postcode-point/restarted broken', until: Date.now() + 1_000, value: { found: 1 } },
        { key: 'postcode-point/', until: Date.now() + 1_000 }], save: async () => undefined });
      const { ask, read: again } = parcel({ point: 'ASKED AGAIN' }, new PostcodePoints({ carrier: 'restarted' }));
      expect(await again({ number: 'KEPT0001' })).toMatchObject({ pickup_point: SHOP });
      expect(await again({ number: 'KEPT0002' })).toMatchObject({ dpd_postcode_verified: false });
      expect(ask).not.toHaveBeenCalled();
      await again({ number: 'KEPT0001', postcode: '20095' });
      expect(ask).toHaveBeenCalledTimes(1);
    } finally {
      resetAdapterHolds();
    }
  });
});
