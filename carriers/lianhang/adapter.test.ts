import { describe, expect, it, vi } from 'vitest';
import { carrierIdFromName } from '../../core/catalog/hints.js';
import { detectCarrierMatch, parseTrackingInput } from '../../core/detection/index.js';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { adapter } from './adapter.js';

// A made-up number, and the tracker's answer for it.
const UNKNOWN = 'TEST0000000001';
const NOT_FOUND = `[{"no":"${UNKNOWN}","status":"查询不到","fromCountry":"","toCountry":"","lastDetail":"","updateTime":"","details":[],"days":""}]`;
const reply = (body: string, status = 200) => new Response(body, { status, headers: { 'Content-Type': 'text/html; charset=utf-8' } });
const environment = (fetcher: typeof fetch) => ({ fetcher, recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });

describe('Lianhang Supply Chain', () => {
  it('takes the forwarder’s names, claims LXGYL, ten digits and CN, and reads the number out of a link to its tracker', () => {
    for (const name of ['Lianhang Supply Chain', 'Shenzhen Lianhang Supply Chain', '联行供应链', '深圳联行供应链']) expect(carrierIdFromName(name), name).toBe('lianhang');
    expect(detectCarrierMatch('LXGYL9900000001CN')).toMatchObject({ carrier: 'lianhang', confidence: 'high', candidates: ['lianhang'] });
    for (const other of [UNKNOWN, 'LXGYL990000001CN', 'LXGYL99000000011CN', 'LXGYL9900000001US', 'LXGY9900000001CN']) {
      expect(detectCarrierMatch(other).candidates ?? [], other).not.toContain('lianhang');
    }
    expect(parseTrackingInput(`https://api.szlxgyl.com/index/tracknumber/track?nos=${UNKNOWN}`)).toMatchObject({ trackingNumber: UNKNOWN, carrier: 'lianhang' });
  });

  it('asks its own tracker of CTTYEX’s system for the whole number, and reads the system’s unknown answer as not found', async () => {
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async () => reply(NOT_FOUND));
    await expect(adapter(environment(fetcher)).track({ number: ` ${UNKNOWN.toLowerCase()} ` })).rejects.toMatchObject({ kind: 'not_found' });
    expect(String(fetcher.mock.calls[0]![0])).toBe(`https://api.szlxgyl.com/index/tracknumber/getTrackingByNos?nos=${UNKNOWN}`);
    await expect(adapter(environment(fetcher)).recognize!(UNKNOWN)).resolves.toEqual({ known: false });
  });

  it('keeps a found parcel’s registration and holds the script’s steps back, each on its own wall clock', async () => {
    const found = [{ no: 'LXGYL9900000001CN', status: '成功签收', fromCountry: '中国', toCountry: '美国', lastDetail: 'Las vegas, Nevada, 00000 Delivered', updateTime: '2026-05-27 13:38:38', details: [
      { create_time: '2026-05-27 13:38:38', content: 'Las vegas, Nevada, 00000 Delivered' },
      { create_time: '2026-05-08 11:58:20', content: 'Los Angeles Import customs clearance' },
      { create_time: '2026-04-25 22:34:42', content: 'Order information received' },
    ], days: '31 天' }];
    const result = await adapter(environment(vi.fn<typeof fetch>().mockResolvedValue(reply(JSON.stringify(found))))).track({ number: 'LXGYL9900000001CN' });
    expect(result).toMatchObject({ status: 'pending', current_stage: 'registered', last_update: null, last_update_local: '2026-04-25T22:34:42',
      destination_country: 'US' });
    expect(result.events!.map((event) => [event.local_time, event.time, event.stage])).toEqual([['2026-04-25T22:34:42', undefined, 'registered']]);
    expect(result.planned_events!.map((step) => [step.local_time, step.stage])).toEqual([
      ['2026-05-08T11:58:20', 'customs'], ['2026-05-27T13:38:38', 'delivered']]);
  });

  it('reads a moved route as a transport failure, never as not found', async () => {
    const moved = vi.fn<typeof fetch>().mockResolvedValue(reply('', 404));
    await expect(adapter(environment(moved)).track({ number: UNKNOWN })).rejects.toMatchObject({ kind: 'transport' });
  });
});
