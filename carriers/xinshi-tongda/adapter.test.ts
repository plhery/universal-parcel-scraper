import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { carrierIdFromName } from '../../core/catalog/hints.js';
import { statusMapAnswer } from '../../core/catalog/statusMaps.js';
import { detectCarrierMatch, parseTrackingInput } from '../../core/detection/index.js';
import { normalizeStatusWording } from '../../core/status/statusMap.js';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { TENANT, adapter } from './adapter.js';

// A made-up number, which the tracker answers as unknown.
const UNKNOWN = 'TEST0000000001';
const shared = (name: string) => readFileSync(new URL(`../gzyl/fixtures/${name}`, import.meta.url), 'utf8');
const reply = (body: string) => new Response(body, { headers: { 'Content-Type': 'text/html;charset=UTF-8' } });
const environment = (fetcher: typeof fetch) => ({ fetcher, recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });
const unknownReplies = () => vi.fn<typeof fetch>().mockResolvedValueOnce(reply(shared('no-track.json')))
  .mockResolvedValueOnce(reply(shared('page-unknown.html').replaceAll('NOTFOUND000001', UNKNOWN)));

describe('Xinshi Tongda International', () => {
  it('takes the forwarder’s names, names it for its own numbers and reads the number out of a link to its tracker', () => {
    for (const name of ['Xinshi Tongda International', '新时通达', '新时通达国际物流', '深圳市新时通达国际物流有限公司', 'XSTD']) expect(carrierIdFromName(name), name).toBe('xinshi-tongda');
    expect(parseTrackingInput('XSTD99999999CN')).toMatchObject({ carrier: 'xinshi-tongda', confidence: 'high' });
    for (const number of [UNKNOWN, 'XSTD9999999CN', 'XSTD999999999CN', 'XSTD99999999US']) expect(detectCarrierMatch(number).candidates ?? [], number).not.toContain('xinshi-tongda');
    expect(parseTrackingInput(`http://xstd.hailei2018.com:8082/trackIndex.htm?documentCode=${UNKNOWN}`))
      .toMatchObject({ trackingNumber: UNKNOWN, carrier: 'xinshi-tongda' });
  });

  it('asks its own Hualei tracker over plain HTTP, and settles the interface’s no-row answer with the page', async () => {
    const fetcher = unknownReplies();
    await expect(adapter(environment(fetcher)).track({ number: ` ${UNKNOWN.toLowerCase()} ` })).rejects.toMatchObject({ kind: 'not_found' });
    expect(fetcher.mock.calls.map(([url, init]) => [String(url), init?.method])).toEqual([
      ['http://xstd.hailei2018.com:8082/selectTrack.htm?documentCode=TEST0000000001', 'GET'], ['http://xstd.hailei2018.com:8082/trackIndex.htm', 'POST'],
    ]);
    await expect(adapter(environment(unknownReplies())).recognize!(UNKNOWN)).resolves.toEqual({ known: false });
  });

  it('stages the platform’s own rows as its other tenants do, and shows the Chinese ones in its English', () => {
    expect(TENANT.stage(null, normalizeStatusWording('货物电子信息已经收到'))).toBe('registered');
    expect(TENANT.stage(null, normalizeStatusWording('Package received and scanned at warehouse'))).toBe('accepted');
    expect(TENANT.stage(null, normalizeStatusWording('货物离开操作中心'))).toBe('in_transit');
    expect(TENANT.english?.(null, normalizeStatusWording('货物离开操作中心'), '货物离开操作中心')).toBe('Goods left the operation center');
    expect(TENANT.stage(null, normalizeStatusWording('货物已清关完成，Import customs clearance complete'))).toBe('in_transit');
    expect(statusMapAnswer({ carrier: 'xinshi-tongda', providerCode: null, description: '货物已清关完成，Import customs clearance complete' })).toMatchObject({ kind: 'mapped', stage: 'in_transit' });
    expect(TENANT.stage(null, normalizeStatusWording('Last mile label is created'))).toBeUndefined();
    // The last mile's label, the destination post's notice of an announced parcel and a flight booked, any day, keep the stage of the scan before them.
    for (const wording of ['Last mile label is printed', 'We have received information about your incoming item from the sender', '预计配载航班12月3日,Expected flight on December 3th', '预计配载航班1月21日，Expected flight on January 21st']) {
      expect(TENANT.stage(null, normalizeStatusWording(wording)), wording).toBeUndefined();
      expect(TENANT.notice?.(null, normalizeStatusWording(wording)), wording).toBe(true);
      expect(statusMapAnswer({ carrier: 'xinshi-tongda', providerCode: null, description: wording }), wording)
        .toEqual({ kind: 'intentional_gap', note: expect.any(String) });
    }
    expect(TENANT.notice?.(null, normalizeStatusWording('预计配载航班'))).toBe(false);
  });

  it('sends nothing for a number the tracker cannot be asked for', async () => {
    const fetcher = vi.fn<typeof fetch>();
    for (const number of ['TEST', `${UNKNOWN},${UNKNOWN}`, 'x'.repeat(41)]) {
      await expect(adapter(environment(fetcher)).track({ number }), number).rejects.toMatchObject({ kind: 'invalid_input' });
    }
    expect(fetcher).not.toHaveBeenCalled();
  });
});
