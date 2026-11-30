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

describe('Huiyangda International Logistics', () => {
  it('takes the forwarder’s names, claims no shape and reads the number out of a link to its tracker', () => {
    for (const name of ['Huiyangda International Logistics', 'HYD', 'HYD Logistics', '汇洋达物流', '汇洋达国际物流', '深圳市汇洋达国际物流有限公司']) expect(carrierIdFromName(name), name).toBe('huiyangda');
    expect(detectCarrierMatch(UNKNOWN).candidates ?? []).not.toContain('huiyangda');
    expect(parseTrackingInput(`https://api.szhydo.cn/index/tracknumber/track?nos=${UNKNOWN}`)).toMatchObject({ trackingNumber: UNKNOWN, carrier: 'huiyangda' });
  });

  it('asks its own tracker of CTTYEX’s system for the whole number, and reads the system’s unknown answer as not found', async () => {
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async () => reply(NOT_FOUND));
    await expect(adapter(environment(fetcher)).track({ number: ` ${UNKNOWN.toLowerCase()} ` })).rejects.toMatchObject({ kind: 'not_found' });
    expect(String(fetcher.mock.calls[0]![0])).toBe(`https://api.szhydo.cn/index/tracknumber/getTrackingByNos?nos=${UNKNOWN}`);
    await expect(adapter(environment(fetcher)).recognize!(UNKNOWN)).resolves.toEqual({ known: false });
  });

  it('reads a moved route as a transport failure, never as not found', async () => {
    const moved = vi.fn<typeof fetch>().mockResolvedValue(reply('', 404));
    await expect(adapter(environment(moved)).track({ number: UNKNOWN })).rejects.toMatchObject({ kind: 'transport' });
  });
});
