import { afterEach, describe, expect, it, vi } from 'vitest';
import type { CarrierResult } from '../result/index.js';
import { PointDirectory, withPointAddress } from './pointDirectory.js';

const waiting = (point: string | null = 'SYNTHETIC SHOP'): CarrierResult => ({
  status: 'in_transit', current_stage: 'ready_for_pickup', last_status_text: 'Ready', last_update: null, events: [],
  ...(point ? { pickup_point: point } : {}),
});
const ADDRESS = 'SYNTHETIC SHOP\n1 SYNTHETIC STREET';

afterEach(() => vi.useRealTimers());

describe("a point's address from the carrier's directory", () => {
  it('is added to the point the history names, in the time the lookup has left', async () => {
    const read = vi.fn(async () => ADDRESS);
    await expect(withPointAddress(waiting(), { leftMs: 20_000 }, read)).resolves.toEqual({ ...waiting(), pickup_point: ADDRESS });
    expect(read).toHaveBeenLastCalledWith('SYNTHETIC SHOP', { timeoutMs: 5_000, signal: undefined });
    await withPointAddress(waiting(), { leftMs: 1_700.5 }, read);
    // Half a second stays for the history already read.
    expect(read).toHaveBeenLastCalledWith('SYNTHETIC SHOP', { timeoutMs: 1_200, signal: undefined });
    expect(read).toHaveBeenCalledTimes(2);
    // Without a point, a parcel that waits there or time to ask there is no request.
    const collected: CarrierResult = { ...waiting(), current_stage: 'delivered' };
    for (const [result, leftMs] of [[waiting(null), 20_000], [collected, 20_000], [waiting(), 1_400], [waiting(), -5]] as const) {
      expect(await withPointAddress(result, { leftMs }, read)).toBe(result);
    }
    expect(read).toHaveBeenCalledTimes(2);
  });

  it('leaves the history as it is when the directory fails or does not know the point', async () => {
    const result = waiting();
    for (const read of [async () => null, async () => undefined, async () => '', async () => { throw new Error('unreachable'); }]) {
      expect(await withPointAddress(result, { leftMs: 20_000 }, read)).toBe(result);
    }
  });

  it("ends with the caller's cancellation alone", async () => {
    const abort = new AbortController();
    const reason = new Error('cancelled');
    const lookup = withPointAddress(waiting(), { leftMs: 20_000, signal: abort.signal }, async () => { abort.abort(reason); throw new Error('stopped'); });
    await expect(lookup).rejects.toBe(reason);
  });
});

describe('a directory of points', () => {
  it('is read once a day for each id', async () => {
    vi.useFakeTimers({ now: new Date('2026-03-02T10:00:00Z') });
    const load = vi.fn(async (_request: unknown, id: string) => `answer ${id}`);
    const directory = new PointDirectory(load);
    await expect(directory.read({ timeoutMs: 1 })).resolves.toBe('answer ');
    await expect(directory.read({ timeoutMs: 1 }, 'A')).resolves.toBe('answer A');
    await directory.read({ timeoutMs: 1 }, 'A');
    expect(load).toHaveBeenCalledTimes(2);
    vi.setSystemTime(new Date('2026-03-03T10:00:01Z'));
    await directory.read({ timeoutMs: 1 }, 'A');
    expect(load).toHaveBeenCalledTimes(3);
  });

  it('rests for ten minutes after a failure, but not after a cancellation', async () => {
    vi.useFakeTimers({ now: new Date('2026-03-02T10:00:00Z') });
    const load = vi.fn<() => Promise<string>>(async () => { throw new Error('unreachable'); });
    const directory = new PointDirectory(load);
    const abort = new AbortController();
    abort.abort(new Error('cancelled'));
    await expect(directory.read({ timeoutMs: 5_000, signal: abort.signal })).rejects.toThrow('cancelled');
    await expect(directory.read({ timeoutMs: 5_000 })).rejects.toThrow('unreachable');
    await expect(directory.read({ timeoutMs: 5_000 })).resolves.toBeUndefined();
    expect(load).toHaveBeenCalledTimes(2);
    load.mockResolvedValue('answer');
    vi.setSystemTime(new Date('2026-03-02T10:10:01Z'));
    await expect(directory.read({ timeoutMs: 5_000 })).resolves.toBe('answer');
  });

  it("rests after a carrier's own shorter read time is used up", async () => {
    vi.useFakeTimers({ now: new Date('2026-03-02T10:00:00Z') });
    const load = vi.fn(({ timeoutMs }: { timeoutMs: number }) => new Promise<string>((_resolve, reject) => { setTimeout(() => reject(new Error('timed out')), timeoutMs); }));
    const directory = new PointDirectory(load, 2_000);
    const first = expect(directory.read({ timeoutMs: 2_000 })).rejects.toThrow('timed out');
    await vi.advanceTimersByTimeAsync(2_000);
    await first;
    await expect(directory.read({ timeoutMs: 2_000 })).resolves.toBeUndefined();
    expect(load).toHaveBeenCalledTimes(1);
  });

  it('does not rest after a read cut short by the little time its lookup had left', async () => {
    vi.useFakeTimers({ now: new Date('2026-03-02T10:00:00Z') });
    const load = vi.fn(({ timeoutMs }: { timeoutMs: number }) => new Promise<string>((resolve, reject) => {
      setTimeout(() => resolve('answer'), 1_400);
      setTimeout(() => reject(new Error('timed out')), timeoutMs);
    }));
    const directory = new PointDirectory(load);
    const late = expect(directory.read({ timeoutMs: 1_100 })).rejects.toThrow('timed out');
    await vi.advanceTimersByTimeAsync(1_100);
    await late;
    const next = directory.read({ timeoutMs: 5_000 });
    await vi.advanceTimersByTimeAsync(1_400);
    await expect(next).resolves.toBe('answer');
    // A directory that failed before that time was up rests as any other.
    const refused = vi.fn(async () => { throw new Error('refused'); });
    const resting = new PointDirectory(refused);
    await expect(resting.read({ timeoutMs: 1_100 })).rejects.toThrow('refused');
    await expect(resting.read({ timeoutMs: 5_000 })).resolves.toBeUndefined();
  });

  it('forgets the oldest answers over five hundred', async () => {
    const load = vi.fn(async (_request: unknown, id: string) => id);
    const directory = new PointDirectory(load);
    for (let id = 0; id <= 500; id++) await directory.read({ timeoutMs: 1 }, String(id));
    await directory.read({ timeoutMs: 1 }, '500');
    expect(load).toHaveBeenCalledTimes(501);
    await directory.read({ timeoutMs: 1 }, '0');
    expect(load).toHaveBeenCalledTimes(502);
  });
});
