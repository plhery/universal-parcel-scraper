import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { carrierIdFromName } from '../../core/catalog/hints.js';
import { detectCarrierMatch, parseTrackingInput } from '../../core/detection/index.js';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { adapter, GOEX, GOEX_API, GOEX_SITE, goexLookupUrl, normalizeGoexNumber } from './adapter.js';

// Made-up numbers: the synthetic record's waybill, and one the tracker answers as unknown.
const NUMBER = 'GX99000017NZ';
const UNKNOWN = 'GX99000025NZ';
const bytes = (name: string) => readFileSync(new URL(`./fixtures/${name}`, import.meta.url));
const response = (body: BodyInit, init: ResponseInit = {}) => new Response(body, { status: 200, headers: { 'content-type': 'text/html' }, ...init });
const environment = (fetcher: typeof fetch) => ({ fetcher, recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });

describe('Shianda Express', () => {
  it('takes the courier’s names, claims no shape and reads the number out of links to its tracking server', () => {
    for (const name of ['Shianda Express', '时安达速递', 'Go Express New Zealand']) expect(carrierIdFromName(name), name).toBe('goex');
    expect(detectCarrierMatch(NUMBER).candidates ?? []).not.toContain('goex');
    const link = `https://www.goex.co.nz/cgi-bin/GInfo.dll?MfcISAPICommand=EmmisTrack&cno=${NUMBER}`;
    expect(parseTrackingInput(link)).toMatchObject({ trackingNumber: NUMBER, carrier: 'goex' });
  });

  it('asks its own GInfo server over HTTPS for the whole number, and reads its -102 as not found', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(response(bytes('not-found.txt')));
    await expect(adapter(environment(fetcher)).track({ number: ` ${UNKNOWN.toLowerCase()} ` })).rejects.toMatchObject({ kind: 'not_found' });
    expect(fetcher).toHaveBeenCalledOnce();
    const [url, init] = fetcher.mock.calls[0]!;
    expect(String(url)).toBe(goexLookupUrl(UNKNOWN));
    const asked = new URL(String(url));
    expect(`${asked.origin}${asked.pathname}`).toBe(GOEX_API);
    expect(Object.fromEntries(asked.searchParams)).toEqual({ MfcISAPICommand: 'EmsApiTrack', cno: UNKNOWN });
    expect(init).toMatchObject({ method: 'GET', redirect: 'manual', headers: { Referer: GOEX_SITE } });
    const unknown = vi.fn<typeof fetch>().mockResolvedValue(response(bytes('not-found.txt')));
    await expect(adapter(environment(unknown)).recognize!(UNKNOWN)).resolves.toEqual({ known: false });
  });

  it('decodes a GB record and reads it newest first on its wall clocks', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(response(bytes('found.txt')));
    const result = await adapter(environment(fetcher)).track({ number: NUMBER });
    expect(result.events!.map(({ local_time: local, location, description, stage }) => [local, location, description, stage])).toEqual([
      ['2026-09-18T14:05', 'GUANGZHOU', 'Delivered', 'delivered'],
      ['2026-09-18T08:30', 'GUANGZHOU', 'Out for delivery', 'out_for_delivery'],
      ['2026-09-14T07:15', 'GUANGZHOU', 'Arrived at destination facility', 'in_transit'],
      ['2026-09-09T21:40', 'AUCKLAND', 'Departed from origin facility', 'in_transit'],
      ['2026-09-08T16:20', '奥克兰', '快件已揽收', 'accepted'],
    ]);
    expect(result.events!.every((event) => !event.time)).toBe(true);
    expect(result).toMatchObject({ status: 'delivered', current_stage: 'delivered', last_status_text: 'Delivered',
      last_update_local: '2026-09-18T14:05', destination_country: 'CN', weight_kg: 2.4 });
    // Only the record of the whole number asked is read: the shared client reads another as a changed reply.
    const other = vi.fn<typeof fetch>().mockResolvedValue(response(bytes('found.txt')));
    await expect(adapter(environment(other)).track({ number: UNKNOWN })).rejects.toMatchObject({ kind: 'schema' });
  });

  it('reads anything else as a failure, never as not found', async () => {
    const lookup = (body: BodyInit, init?: ResponseInit) => adapter(environment(vi.fn<typeof fetch>().mockResolvedValue(response(body, init))))
      .track({ number: UNKNOWN });
    await expect(lookup('<html>maintenance</html>')).rejects.toMatchObject({ kind: 'schema' });
    await expect(lookup(bytes('not-found.txt'), { status: 302, headers: { location: '/' } })).rejects.toMatchObject({ kind: 'transport' });
  });

  it('holds no wording of its own and sends nothing for a number it cannot be asked for', async () => {
    expect(GOEX.encoding).toBe('gb18030');
    expect(GOEX.statusMap.gaps).toEqual([]);
    expect(normalizeGoexNumber('gx-9900 0025nz')).toBe(UNKNOWN);
    const fetcher = vi.fn<typeof fetch>();
    for (const number of ['', 'GX1', '1', `${UNKNOWN},${UNKNOWN}`, '9'.repeat(31), 'GOEXPRESS']) {
      await expect(adapter(environment(fetcher)).track({ number }), number).rejects.toMatchObject({ kind: 'invalid_input' });
    }
    expect(fetcher).not.toHaveBeenCalled();
  });
});
