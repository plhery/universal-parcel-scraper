import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { carrierIdFromName } from '../../core/catalog/hints.js';
import { detectCarrierMatch, parseTrackingInput } from '../../core/detection/index.js';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { parseGinfo } from '../hgd/ginfo.js';
import { adapter, CKEEX, CKEEX_API, CKEEX_SITE, ckeexLookupUrl, normalizeCkeexNumber } from './adapter.js';

// A made-up number, which the tracker answers as unknown.
const UNKNOWN = 'CK100000000001';
const fixture = (name: string) => readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8');
const response = (body: string, init: ResponseInit = {}) => new Response(body, { status: 200, headers: { 'content-type': 'text/html' }, ...init });
const environment = (fetcher: typeof fetch) => ({ fetcher, recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });

describe('CkeEx', () => {
  it('takes the forwarder’s names, claims no shape and reads the number out of a link to its tracking page', () => {
    for (const name of ['CkeEx', '希凯易', '浙江希凯易国际货运代理有限公司']) expect(carrierIdFromName(name), name).toBe('ckeex');
    expect(detectCarrierMatch(UNKNOWN).candidates ?? []).not.toContain('ckeex');
    expect(parseTrackingInput(`https://www.ckeex.com/track.html?nos=${UNKNOWN}`)).toMatchObject({ trackingNumber: UNKNOWN, carrier: 'ckeex' });
  });

  it('asks its own GInfo server over HTTPS for the whole number, and reads its -102 as not found', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(response(fixture('not-found.txt')));
    await expect(adapter(environment(fetcher)).track({ number: ` ${UNKNOWN.toLowerCase()} ` })).rejects.toMatchObject({ kind: 'not_found' });
    expect(fetcher).toHaveBeenCalledOnce();
    const [url, init] = fetcher.mock.calls[0]!;
    expect(String(url)).toBe(ckeexLookupUrl(UNKNOWN));
    const asked = new URL(String(url));
    expect(`${asked.origin}${asked.pathname}`).toBe(CKEEX_API);
    expect(Object.fromEntries(asked.searchParams)).toEqual({ MfcISAPICommand: 'EmsApiTrack', cno: UNKNOWN });
    expect(init).toMatchObject({ method: 'GET', redirect: 'manual', headers: { Referer: CKEEX_SITE } });
  });

  it('reads a record newest first, and dates the rows written at Dubai on China’s clock as the page does', () => {
    const result = parseGinfo(CKEEX, fixture('found.txt'), UNKNOWN, Date.parse('2026-04-01T00:00:00Z'));
    expect(result.events!.map(({ local_time, time, time_zone, time_zone_basis, location, description }) =>
      [local_time, time ?? null, time_zone ?? null, time_zone_basis ?? null, location, description])).toEqual([
      ['2026-03-27T15:20', '2026-03-27T15:20:00+08:00', 'Asia/Shanghai', 'carrier', 'DUBAI UAE', 'Delivered'],
      ['2026-03-27T13:30', '2026-03-27T13:30:00+08:00', 'Asia/Shanghai', 'carrier', 'DUBAI UAE', 'Out for delivery'],
      ['2026-03-25T09:05', '2026-03-25T09:05:00+08:00', 'Asia/Shanghai', 'carrier', 'DUBAI UAE.', 'Arrived at destination facility'],
      ['2026-03-21T18:40', null, null, null, 'SHANGHAI', 'Departed from origin facility'],
      ['2026-03-20T10:15', null, null, null, 'SHAOXING', 'Shipment picked up'],
    ]);
    expect(result).toMatchObject({ status: 'delivered', current_stage: 'delivered', last_status_text: 'Delivered',
      last_update: '2026-03-27T15:20:00+08:00', last_update_local: '2026-03-27T15:20', destination_country: 'AE', weight_kg: 2.5 });
  });

  it('reads anything else as a failure, never as not found', async () => {
    const lookup = (body: string, init?: ResponseInit) => adapter(environment(vi.fn<typeof fetch>().mockResolvedValue(response(body, init))))
      .track({ number: UNKNOWN });
    await expect(lookup('<html>maintenance</html>')).rejects.toMatchObject({ kind: 'schema' });
    await expect(lookup(fixture('not-found.txt'), { status: 302, headers: { location: '/' } })).rejects.toMatchObject({ kind: 'transport' });
  });

  it('decodes the server’s GB replies and sends nothing for a number it cannot be asked for', async () => {
    expect(CKEEX.encoding).toBe('gb18030');
    expect(CKEEX.statusMap.gaps).toEqual([]);
    expect(normalizeCkeexNumber('ck-1000 0000 0001')).toBe(UNKNOWN);
    const fetcher = vi.fn<typeof fetch>();
    for (const number of ['', 'CK1', `${UNKNOWN},${UNKNOWN}`, '9'.repeat(31)]) {
      await expect(adapter(environment(fetcher)).track({ number }), number).rejects.toMatchObject({ kind: 'invalid_input' });
    }
    expect(fetcher).not.toHaveBeenCalled();
  });
});
