import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { carrierIdFromName } from '../../core/catalog/hints.js';
import { detectCarrierMatch, parseTrackingInput } from '../../core/detection/index.js';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { adapter, AAIEX, AAIEX_API, AAIEX_SITE, aaiexLookupUrl, normalizeAaiexNumber } from './adapter.js';

// Made-up numbers: the synthetic record's waybill, and one the tracker answers as unknown.
const NUMBER = 'AAEX99000017';
const UNKNOWN = 'AAEX99000025';
const bytes = (name: string) => readFileSync(new URL(`./fixtures/${name}`, import.meta.url));
const response = (body: BodyInit, init: ResponseInit = {}) => new Response(body, { status: 200, headers: { 'content-type': 'text/html' }, ...init });
const environment = (fetcher: typeof fetch) => ({ fetcher, recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });

describe('AAIEX', () => {
  it('takes the forwarder’s names, claims no shape and reads the number out of links to its tracking pages', () => {
    for (const name of ['AAIEX', 'AAIEX国际物流', '湖州美航国际货运代理有限公司']) expect(carrierIdFromName(name), name).toBe('aaiex');
    expect(detectCarrierMatch(NUMBER).candidates ?? []).not.toContain('aaiex');
    for (const link of [`https://www.aaiex.com/tracking?tracknum=${NUMBER}`,
      `https://www.aaiex.com/cgi-bin/GInfo.dll?MfcISAPICommand=EmmisTrack&cno=${NUMBER}`]) {
      expect(parseTrackingInput(link), link).toMatchObject({ trackingNumber: NUMBER, carrier: 'aaiex' });
    }
  });

  it('asks its own GInfo server over HTTPS for the whole number, and reads its -102 as not found', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(response(bytes('not-found.txt')));
    await expect(adapter(environment(fetcher)).track({ number: ` ${UNKNOWN.toLowerCase()} ` })).rejects.toMatchObject({ kind: 'not_found' });
    expect(fetcher).toHaveBeenCalledOnce();
    const [url, init] = fetcher.mock.calls[0]!;
    expect(String(url)).toBe(aaiexLookupUrl(UNKNOWN));
    const asked = new URL(String(url));
    expect(`${asked.origin}${asked.pathname}`).toBe(AAIEX_API);
    expect(Object.fromEntries(asked.searchParams)).toEqual({ MfcISAPICommand: 'EmsApiTrack', cno: UNKNOWN });
    expect(init).toMatchObject({ method: 'GET', redirect: 'manual', headers: { Referer: AAIEX_SITE } });
    const unknown = vi.fn<typeof fetch>().mockResolvedValue(response(bytes('not-found.txt')));
    await expect(adapter(environment(unknown)).recognize!(UNKNOWN)).resolves.toEqual({ known: false });
  });

  it('decodes a GB record and reads it newest first on its wall clocks', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(response(bytes('found.txt')));
    const result = await adapter(environment(fetcher)).track({ number: NUMBER });
    expect(result.events!.map(({ local_time: local, location, description, stage }) => [local, location, description, stage])).toEqual([
      ['2026-09-18T14:05', 'LOS ANGELES', 'Delivered', 'delivered'],
      ['2026-09-18T08:30', 'LOS ANGELES', 'Out for delivery', 'out_for_delivery'],
      ['2026-09-14T07:15', 'LOS ANGELES', 'Arrived at destination facility', 'in_transit'],
      ['2026-09-09T21:40', 'SHANGHAI', 'Departed from origin facility', 'in_transit'],
      ['2026-09-08T16:20', '湖州', '快件已揽收', 'accepted'],
    ]);
    expect(result.events!.every((event) => !event.time)).toBe(true);
    expect(result).toMatchObject({ status: 'delivered', current_stage: 'delivered', last_status_text: 'Delivered',
      last_update_local: '2026-09-18T14:05', destination_country: 'US', weight_kg: 3.2 });
    // Only the record of the whole number asked is read: the shared client reads another as a changed reply.
    const other = vi.fn<typeof fetch>().mockResolvedValue(response(bytes('found.txt')));
    await expect(adapter(environment(other)).track({ number: UNKNOWN })).rejects.toMatchObject({ kind: 'schema' });
  });

  it('reads the same record answered in UTF-8, as some GInfo servers that serve GB pages answer', async () => {
    const utf8 = Buffer.from(new TextDecoder('gb18030').decode(bytes('found.txt')), 'utf8');
    const track = (body: BodyInit) => adapter(environment(vi.fn<typeof fetch>().mockResolvedValue(response(body)))).track({ number: NUMBER });
    const unicode = await track(utf8);
    expect(unicode).toEqual(await track(bytes('found.txt')));
    expect(unicode.events!.at(-1)).toMatchObject({ location: '湖州', description: '快件已揽收' });
  });

  it('reads anything else as a failure, never as not found', async () => {
    const lookup = (body: BodyInit, init?: ResponseInit) => adapter(environment(vi.fn<typeof fetch>().mockResolvedValue(response(body, init))))
      .track({ number: UNKNOWN });
    await expect(lookup('<html>maintenance</html>')).rejects.toMatchObject({ kind: 'schema' });
    await expect(lookup(bytes('not-found.txt'), { status: 302, headers: { location: '/' } })).rejects.toMatchObject({ kind: 'transport' });
  });

  it('holds no wording of its own and sends nothing for a number it cannot be asked for', async () => {
    expect(AAIEX.encoding).toBe('gb18030');
    expect(AAIEX.statusMap.gaps).toEqual([]);
    expect(normalizeAaiexNumber('aaex-9900 0025')).toBe(UNKNOWN);
    const fetcher = vi.fn<typeof fetch>();
    for (const number of ['', 'AA1', '1', `${UNKNOWN},${UNKNOWN}`, '9'.repeat(31)]) {
      await expect(adapter(environment(fetcher)).track({ number }), number).rejects.toMatchObject({ kind: 'invalid_input' });
    }
    expect(fetcher).not.toHaveBeenCalled();
  });
});
