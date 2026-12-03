import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { carrierIdFromName } from '../../core/catalog/hints.js';
import { detectCarrierMatch, parseTrackingInput } from '../../core/detection/index.js';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { adapter, QIANGYAN, QIANGYAN_API, QIANGYAN_SITE, qiangyanLookupUrl, normalizeQiangyanNumber } from './adapter.js';

// A made-up number, which the tracker answers as unknown.
const UNKNOWN = 'QIANGY99000025';
const notFound = () => readFileSync(new URL('./fixtures/not-found.txt', import.meta.url), 'utf8');
const response = (body: string, init: ResponseInit = {}) => new Response(body, { status: 200, headers: { 'content-type': 'text/html' }, ...init });
const environment = (fetcher: typeof fetch) => ({ fetcher, recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });

describe('Qiangyan International', () => {
  it('takes the forwarder’s names, claims no shape and reads the number out of a link to its tracker', () => {
    for (const name of ['Qiangyan International', 'QEP Express', '强焱国际', '强焱国际物流', '上海强焱国际物流有限公司', 'QEP']) expect(carrierIdFromName(name), name).toBe('qiangyan');
    expect(detectCarrierMatch(UNKNOWN).candidates ?? []).not.toContain('qiangyan');
    expect(parseTrackingInput(`http://www.shqyexp.com/cgi-bin/GInfo.dll?MfcISAPICommand=EmmisTrack&cno=${UNKNOWN}`))
      .toMatchObject({ trackingNumber: UNKNOWN, carrier: 'qiangyan' });
    expect(parseTrackingInput(`http://www.qepexp.com/cgi-bin/GInfo.dll?MfcISAPICommand=EmmisTrack&cno=${UNKNOWN}`))
      .toMatchObject({ trackingNumber: UNKNOWN, carrier: 'qiangyan' });
  });

  it('asks its own GInfo server over plain HTTP for the whole number, and reads its -102 as not found', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(response(notFound()));
    await expect(adapter(environment(fetcher)).track({ number: ` ${UNKNOWN.toLowerCase()} ` })).rejects.toMatchObject({ kind: 'not_found' });
    expect(fetcher).toHaveBeenCalledOnce();
    const [url, init] = fetcher.mock.calls[0]!;
    expect(String(url)).toBe(qiangyanLookupUrl(UNKNOWN));
    const asked = new URL(String(url));
    expect(`${asked.origin}${asked.pathname}`).toBe(QIANGYAN_API);
    expect(asked.protocol).toBe('http:');
    expect(Object.fromEntries(asked.searchParams)).toEqual({ MfcISAPICommand: 'EmsApiTrack', cno: UNKNOWN });
    expect(init).toMatchObject({ method: 'GET', redirect: 'manual', headers: { Referer: QIANGYAN_SITE } });
    const unknown = vi.fn<typeof fetch>().mockResolvedValue(response(notFound()));
    await expect(adapter(environment(unknown)).recognize!(UNKNOWN)).resolves.toEqual({ known: false });
  });

  it('reads anything else as a failure, never as not found', async () => {
    const lookup = (body: string, init?: ResponseInit) => adapter(environment(vi.fn<typeof fetch>().mockResolvedValue(response(body, init))))
      .track({ number: UNKNOWN });
    await expect(lookup('<html>maintenance</html>')).rejects.toMatchObject({ kind: 'schema' });
    await expect(lookup(notFound(), { status: 302, headers: { location: '/' } })).rejects.toMatchObject({ kind: 'transport' });
  });

  it('decodes the server’s GB replies, holds no wording of its own and sends nothing for a number it cannot be asked for', async () => {
    expect(QIANGYAN.encoding).toBe('gb18030');
    expect(QIANGYAN.statusMap.gaps).toEqual([]);
    expect(normalizeQiangyanNumber('qian-GY99000025')).toBe(UNKNOWN);
    const fetcher = vi.fn<typeof fetch>();
    for (const number of ['', 'ZH1', `${UNKNOWN},${UNKNOWN}`, '9'.repeat(31)]) {
      await expect(adapter(environment(fetcher)).track({ number }), number).rejects.toMatchObject({ kind: 'invalid_input' });
    }
    expect(fetcher).not.toHaveBeenCalled();
  });
});
