import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { carrierIdFromName } from '../../core/catalog/hints.js';
import { detectCarrierMatch, parseTrackingInput } from '../../core/detection/index.js';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { adapter, LF_EXPRESS, LF_EXPRESS_API, LF_EXPRESS_SITE, lfExpressLookupUrl, normalizeLfExpressNumber } from './adapter.js';
import numbers from './numbers.json' with { type: 'json' };

// A made-up number, which the tracker answers as unknown.
const UNKNOWN = 'LFEXPR99000025';
const NUMBER = numbers.records[0]!.number;
const notFound = () => readFileSync(new URL('./fixtures/not-found.txt', import.meta.url), 'utf8');
const found = () => readFileSync(new URL('./fixtures/found.txt', import.meta.url));
const response = (body: BodyInit, init: ResponseInit = {}) => new Response(body, { status: 200, headers: { 'content-type': 'text/html' }, ...init });
const environment = (fetcher: typeof fetch) => ({ fetcher, recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });

describe('LF Express', () => {
  it('takes the forwarder’s names, claims no shape and reads the number out of a link to its tracker', () => {
    for (const name of ['LF Express', '龙枫速递', '加拿大龙枫速递']) expect(carrierIdFromName(name), name).toBe('lf-express');
    expect(detectCarrierMatch(UNKNOWN).candidates ?? []).not.toContain('lf-express');
    expect(parseTrackingInput(`https://www.lf-express.com/cgi-bin/GInfo.dll?MfcISAPICommand=EmmisTrack&cno=${UNKNOWN}`))
      .toMatchObject({ trackingNumber: UNKNOWN, carrier: 'lf-express' });
  });

  it('asks its own GInfo server over HTTPS for the whole number, and reads its -102 as not found', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(response(notFound()));
    await expect(adapter(environment(fetcher)).track({ number: ` ${UNKNOWN.toLowerCase()} ` })).rejects.toMatchObject({ kind: 'not_found' });
    expect(fetcher).toHaveBeenCalledOnce();
    const [url, init] = fetcher.mock.calls[0]!;
    expect(String(url)).toBe(lfExpressLookupUrl(UNKNOWN));
    const asked = new URL(String(url));
    expect(`${asked.origin}${asked.pathname}`).toBe(LF_EXPRESS_API);
    expect(asked.protocol).toBe('https:');
    expect(Object.fromEntries(asked.searchParams)).toEqual({ MfcISAPICommand: 'EmsApiTrack', cno: UNKNOWN });
    expect(init).toMatchObject({ method: 'GET', redirect: 'manual', headers: { Referer: LF_EXPRESS_SITE } });
    const unknown = vi.fn<typeof fetch>().mockResolvedValue(response(notFound()));
    await expect(adapter(environment(unknown)).recognize!(UNKNOWN)).resolves.toEqual({ known: false });
  });

  it('reads anything else as a failure, never as not found', async () => {
    const lookup = (body: string, init?: ResponseInit) => adapter(environment(vi.fn<typeof fetch>().mockResolvedValue(response(body, init))))
      .track({ number: UNKNOWN });
    await expect(lookup('<html>maintenance</html>')).rejects.toMatchObject({ kind: 'schema' });
    await expect(lookup(notFound(), { status: 302, headers: { location: '/' } })).rejects.toMatchObject({ kind: 'transport' });
  });

  it('reads its public sample’s UTF-8 record newest first on its wall clocks, delivered as its page shows STATE 3', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(response(found()));
    const result = await adapter(environment(fetcher)).track({ number: NUMBER });
    expect(result.events!.map(({ local_time: local, location, description, stage }) => [local, location, description, stage])).toEqual([
      ['2018-01-27T22:45', '中国', '清关完毕，已转国内圆通', 'in_transit'],
      ['2018-01-24T12:28', '中国', '清关中', 'customs'],
      ['2018-01-22T16:14', '中国', '航班已到达中国关口，等待清关', 'customs'],
      ['2018-01-21T23:55', '多伦多皮尔逊机场', '航班已起飞', 'in_transit'],
      ['2018-01-21T04:47', '加拿大龙枫总仓', '包裹已经准备完毕，等待航班送往机场', 'in_transit'],
      ['2018-01-20T16:32', '加拿大', '货物已送到机场货舱，等待起飞', 'in_transit'],
      ['2018-01-18T04:07', '加拿大龙枫门店', '包裹已揽收入库快递仓', 'accepted'],
    ]);
    expect(result.events!.every((event) => !event.time && event.stage_source === 'carrier_map')).toBe(true);
    expect(result).toMatchObject({ status: 'delivered', current_stage: 'delivered', current_stage_source: 'carrier_map',
      last_status_text: '清关完毕，已转国内圆通', last_update_local: '2018-01-27T22:45', destination_country: 'CN', weight_kg: 4.7 });
    // The record names YTO's line and its number, but YTO's rules do not take that number, so no delivery carrier is named.
    expect(result.delivery_carrier).toBeUndefined();
    const delivered = vi.fn<typeof fetch>().mockResolvedValue(response(found()));
    await expect(adapter(environment(delivered)).recognize!(NUMBER)).resolves.toMatchObject({ known: true });
  });

  it('decodes a GB reply, holds its wordings without gaps and sends nothing for a number it cannot be asked for', async () => {
    expect(LF_EXPRESS.encoding).toBe('gb18030');
    expect(LF_EXPRESS.statusMap.gaps).toEqual([]);
    expect(normalizeLfExpressNumber('lfex-PR99000025')).toBe(UNKNOWN);
    const fetcher = vi.fn<typeof fetch>();
    for (const number of ['', 'ZH1', `${UNKNOWN},${UNKNOWN}`, '9'.repeat(31)]) {
      await expect(adapter(environment(fetcher)).track({ number }), number).rejects.toMatchObject({ kind: 'invalid_input' });
    }
    expect(fetcher).not.toHaveBeenCalled();
  });
});
