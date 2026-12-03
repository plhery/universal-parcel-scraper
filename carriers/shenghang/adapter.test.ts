import { describe, expect, it, vi } from 'vitest';
import { carrierIdFromName } from '../../core/catalog/hints.js';
import { detectCarrierMatch } from '../../core/detection/index.js';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { parseOrderTrackingReply } from '../tian-yun/orderTracking.js';
import { adapter, TENANT } from './adapter.js';

// A made-up number, and the store's answer for a number the firm does not hold, as it gave it.
const UNKNOWN = 'TEST0000000001';
const NOT_FOUND = '{"result":0,"telephone":"","data":[],"wlsp":"DH"}';
const row = (date: string, time: string, order_status: string, location = '') => ({ date, time, order_status, location,
  unix_time: 1_763_600_000 });
// A synthetic found reply in the shape the query page's script reads: rows newest first, each a date, a time, a text and a place.
const FOUND = JSON.stringify({ result: 1, telephone: '0123456789', wlsp: 'DH', data: [
  row('2026-11-20', '08:15:00', '已到达吉隆坡仓库', 'Kuala Lumpur'),
  row('2026-11-17', '17:30:00', '已入库', '广州'),
] });
const reply = (body: string, init: ResponseInit = {}) => new Response(body, { status: 200, headers: { 'Content-Type': 'application/json' }, ...init });
const environment = (fetcher: typeof fetch) => ({ fetcher, recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });

describe('Shenghang International Logistics', () => {
  it('takes the firm’s names and claims no shape', () => {
    for (const name of ['Shenghang', '盛航国际物流']) expect(carrierIdFromName(name), name).toBe('shenghang');
    expect(detectCarrierMatch(UNKNOWN).candidates ?? []).not.toContain('shenghang');
  });

  it('asks the store as its query page does, and reads an empty list as not found', async () => {
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async () => reply(NOT_FOUND));
    await expect(adapter(environment(fetcher)).track({ number: ` ${UNKNOWN.toLowerCase()} ` })).rejects.toMatchObject({ kind: 'not_found' });
    expect(String(fetcher.mock.calls[0]![0])).toBe(`https://www.shenghanggj.com/ordertrackingapi?s=json&order_tracking_search=${UNKNOWN}`);
    expect(fetcher.mock.calls[0]![1]).toMatchObject({ redirect: 'manual', headers: { Referer: 'https://www.shenghanggj.com/checkexpress' } });
    await expect(adapter(environment(fetcher)).recognize!(UNKNOWN)).resolves.toEqual({ known: false });
  });

  it('reads the rows on their wall clocks, with their places, and keeps no telephone', async () => {
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async () => reply(FOUND));
    const result = await adapter(environment(fetcher)).track({ number: UNKNOWN });
    expect(result.events!.map((event) => [event.local_time, event.location, event.description])).toEqual([
      ['2026-11-20T08:15:00', 'Kuala Lumpur', '已到达吉隆坡仓库'],
      ['2026-11-17T17:30:00', '广州', '已入库'],
    ]);
    expect(result).toMatchObject({ last_update: null, last_update_local: '2026-11-20T08:15:00' });
    expect(JSON.stringify(result)).not.toMatch(/0123456789|wlsp/u);
  });

  it('never reads a malformed or challenged reply as not found, and sends nothing for a bad number', async () => {
    expect(() => parseOrderTrackingReply(TENANT, '{"result":0,"wlsp":"DH"}', UNKNOWN)).toThrow(expect.objectContaining({ kind: 'schema' }));
    expect(() => parseOrderTrackingReply(TENANT, '<html><title>Just a moment...</title></html>', UNKNOWN))
      .toThrow(expect.objectContaining({ kind: 'challenge' }));
    const failing = vi.fn<typeof fetch>().mockImplementation(async () => reply('<html>Not Found</html>', { status: 404 }));
    await expect(adapter(environment(failing)).track({ number: UNKNOWN }, { budgetMs: 5000 })).rejects.toMatchObject({ kind: 'transport' });
    const unused = vi.fn<typeof fetch>();
    await expect(adapter(environment(unused)).track({ number: `${UNKNOWN}&s=x` })).rejects.toMatchObject({ kind: 'invalid_input' });
    expect(unused).not.toHaveBeenCalled();
  });
});
