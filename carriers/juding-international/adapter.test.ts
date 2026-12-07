import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { carrierIdFromName } from '../../core/catalog/hints.js';
import { detectCarrierMatch, parseTrackingInput } from '../../core/detection/index.js';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { adapter, JUDING_INTERNATIONAL, JUDING_INTERNATIONAL_API, JUDING_INTERNATIONAL_SITE, judingInternationalLookupUrl, normalizeJudingInternationalNumber } from './adapter.js';

// A made-up number, which the tracker answers as unknown.
const UNKNOWN = 'JUDING99000025';
// The waybill Kuaidi100's carrier list gives as Juding's sample; found.txt is the tracker's reply for it.
const NUMBER = 'D3920200507094921617';
const notFound = () => readFileSync(new URL('./fixtures/not-found.txt', import.meta.url), 'utf8');
const found = () => readFileSync(new URL('./fixtures/found.txt', import.meta.url));
const response = (body: BodyInit, init: ResponseInit = {}) => new Response(body, { status: 200, headers: { 'content-type': 'text/html' }, ...init });
const environment = (fetcher: typeof fetch) => ({ fetcher, recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });

describe('Juding International', () => {
  it('takes the forwarder’s names, claims no shape and reads the number out of a link to its tracker', () => {
    for (const name of ['Juding International', 'JD-168', '聚鼎国际', '聚鼎国际专线', '东莞市聚鼎物流有限公司']) expect(carrierIdFromName(name), name).toBe('juding-international');
    expect(detectCarrierMatch(UNKNOWN).candidates ?? []).not.toContain('juding-international');
    expect(parseTrackingInput(`http://www.jd-168.com/cgi-bin/GInfo.dll?MfcISAPICommand=EmmisTrack&cno=${UNKNOWN}`))
      .toMatchObject({ trackingNumber: UNKNOWN, carrier: 'juding-international' });
  });

  it('asks its own GInfo server over plain HTTP for the whole number, and reads its -102 as not found', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(response(notFound()));
    await expect(adapter(environment(fetcher)).track({ number: ` ${UNKNOWN.toLowerCase()} ` })).rejects.toMatchObject({ kind: 'not_found' });
    expect(fetcher).toHaveBeenCalledOnce();
    const [url, init] = fetcher.mock.calls[0]!;
    expect(String(url)).toBe(judingInternationalLookupUrl(UNKNOWN));
    const asked = new URL(String(url));
    expect(`${asked.origin}${asked.pathname}`).toBe(JUDING_INTERNATIONAL_API);
    expect(asked.protocol).toBe('http:');
    expect(Object.fromEntries(asked.searchParams)).toEqual({ MfcISAPICommand: 'EmsApiTrack', cno: UNKNOWN });
    expect(init).toMatchObject({ method: 'GET', redirect: 'manual', headers: { Referer: JUDING_INTERNATIONAL_SITE } });
    const unknown = vi.fn<typeof fetch>().mockResolvedValue(response(notFound()));
    await expect(adapter(environment(unknown)).recognize!(UNKNOWN)).resolves.toEqual({ known: false });
  });

  it('reads anything else as a failure, never as not found', async () => {
    const lookup = (body: string, init?: ResponseInit) => adapter(environment(vi.fn<typeof fetch>().mockResolvedValue(response(body, init))))
      .track({ number: UNKNOWN });
    await expect(lookup('<html>maintenance</html>')).rejects.toMatchObject({ kind: 'schema' });
    await expect(lookup(notFound(), { status: 302, headers: { location: '/' } })).rejects.toMatchObject({ kind: 'transport' });
  });

  it('reads the server’s UTF-8 record newest first on its wall clocks, delivered as its page shows STATE 3', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(response(found()));
    const result = await adapter(environment(fetcher)).track({ number: NUMBER });
    expect(result.events!.map(({ local_time: local, location, description, stage }) => [local, location, description, stage])).toEqual([
      ['2020-05-12T17:01', '樹林營業所', '順利送達', 'delivered'],
      ['2020-05-12T06:00', '樹林營業所', '配送中', 'out_for_delivery'],
      ['2020-05-11T09:59', '北二特販三所', '已集貨', 'in_transit'],
      ['2020-05-07T16:07', undefined, '快件離開轉運中心發往目的地', 'in_transit'],
      ['2020-05-07T16:07', undefined, '快件已打包', 'accepted'],
      ['2020-05-07T11:32', undefined, '订单信息已收入', 'registered'],
    ]);
    expect(result.events!.every((event) => !event.time)).toBe(true);
    expect(result).toMatchObject({ status: 'delivered', current_stage: 'delivered', last_status_text: '順利送達',
      last_update_local: '2020-05-12T17:01', weight_kg: 0.22 });
    // T-CAT delivers it, but detection does not offer T-CAT for its number, so no delivery carrier is named.
    expect(result.delivery_carrier).toBeUndefined();
  });

  it('holds no encoding of its own and sends nothing for a number it cannot be asked for', async () => {
    expect(JUDING_INTERNATIONAL.encoding).toBeUndefined();
    expect(JUDING_INTERNATIONAL.statusMap.gaps).toEqual([]);
    expect(normalizeJudingInternationalNumber('judi-NG99000025')).toBe(UNKNOWN);
    const fetcher = vi.fn<typeof fetch>();
    for (const number of ['', 'ZH1', `${UNKNOWN},${UNKNOWN}`, '9'.repeat(31)]) {
      await expect(adapter(environment(fetcher)).track({ number }), number).rejects.toMatchObject({ kind: 'invalid_input' });
    }
    expect(fetcher).not.toHaveBeenCalled();
  });
});
