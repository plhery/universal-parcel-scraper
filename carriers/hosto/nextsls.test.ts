import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { classifyWording } from '../../core/status/index.js';
import { normalizeNextSlsNumber, parseNextSlsReply, readNextSls, type NextSlsTenant } from './nextsls.js';

// The reply a NextSLS tenant gave for a client's reference, archived at
// https://web.archive.org/web/20260403190709/https://gzxtgs.nextsls.com/tracking/app?inajax=1&tracking_number=XTSE2601-552
const found = readFileSync(new URL('./fixtures/found.json', import.meta.url), 'utf8');
// The platform's answer for a made-up number.
const failure = readFileSync(new URL('./fixtures/generic-failure.json', import.meta.url), 'utf8');
const tenant: NextSlsTenant = {
  carrier: 'hosto', provider: 'Example Tenant', origin: 'https://example.nextsls.com',
  stage: (description) => {
    const worded = classifyWording(description, 'in_transit');
    return worded.source !== 'none' ? worded : null;
  },
  statusMap: { stage: () => undefined, gaps: [] },
};

describe('NextSLS tracker', () => {
  it('reads a shipment by its client reference or its id, with rows on their wall clocks or their day alone', () => {
    const result = parseNextSlsReply(found, 'xtse2601-552', tenant);
    expect(result.events?.map(({ local_time, description, location }) => [local_time, description, location])).toEqual([
      ['2026-03-30', '推迟到港 ETA delay to 2026/4/3', 'NL'],
      ['2026-02-28', '已开船 Vessel Departured,OBD: 2026-02-28 ETA:2026-03-30 V/V：EVER AEON 1388-007W by COSCO to Rotterdam', 'SZ'],
      ['2026-02-25', '船司甩柜 Change of Vessel To EVER AEON 1388-007W ETD:2026-02-28', 'SZ'],
      ['2026-02-18', '推迟开船 ETD delay to 2026/02/19', 'SZ'],
      ['2026-02-12', '出口放行 Customs release ETD:2026-02-17 V/V：EVER GLOBE 1387-025W by COSCO to Rotterdam', 'SZ'],
      ['2026-02-10', '待确认', 'SZ'],
      ['2026-02-07T11:25:33', '广州集散中心 已收货', 'CN'],
      ['2026-02-07T11:24:39', '已下单', undefined],
      ['2026-02-07', '已下单', 'SZ'],
    ]);
    expect(result).toMatchObject({ last_status_text: '推迟到港 ETA delay to 2026/4/3', last_update: null, last_update_local: '2026-03-30',
      canonical_tracking_number: 'XT10009908' });
    expect(result.events?.every((event) => event.time === undefined)).toBe(true);
    expect(JSON.stringify(result)).not.toContain('67120');
    expect(parseNextSlsReply(found, 'XT10009908', tenant).canonical_tracking_number).toBeUndefined();
  });

  it('leaves the platform\'s generic failure and an answer about another shipment inconclusive', () => {
    expect(() => parseNextSlsReply(failure, 'TEST0000000001', tenant)).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    expect(() => parseNextSlsReply(found, 'XTSE2601-553', tenant)).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
  });

  it('refuses a browser check, a page and a reply without its shipment or with a bad row', () => {
    expect(() => parseNextSlsReply('<html><title>Just a moment...</title></html>', 'TEST0000000001', tenant))
      .toThrow(expect.objectContaining({ kind: 'challenge' }));
    for (const body of ['<html></html>', '{"status":1,"data":{}}', '{"status":2}', found.replace('"2026-02-07 11:25:33"', '"2026-02-30 11:25:33"')]) {
      expect(() => parseNextSlsReply(body, 'XTSE2601-552', tenant), body.slice(0, 40)).toThrow(expect.objectContaining({ kind: 'schema' }));
    }
    const bare = JSON.stringify({ status: 1, data: { shipment: { shipment_id: 'XT10009908', traces: [] } } });
    expect(() => parseNextSlsReply(bare, 'XT10009908', tenant)).toThrow(expect.objectContaining({ name: 'NoHistoryError' }));
  });

  it('asks the tenant\'s guest lookup once, and refuses numbers it cannot be asked for', async () => {
    expect(normalizeNextSlsNumber(' xt_100 ', 'Example Tenant')).toBe('XT_100');
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(new Response(found, { headers: { 'content-type': 'text/html; charset=utf-8' } }));
    await expect(readNextSls('XTSE2601-552', tenant, { fetcher }, new AbortController().signal, 5000)).resolves.toMatchObject({ status: 'in_transit' });
    expect(fetcher.mock.calls.map(([url, init]) => [String(url), init?.method]))
      .toEqual([['https://example.nextsls.com/tracking/app?inajax=1&tracking_number=XTSE2601-552', 'GET']]);
    const moved = vi.fn<typeof fetch>().mockResolvedValue(new Response('', { status: 302, headers: { location: '/login' } }));
    await expect(readNextSls('XTSE2601-552', tenant, { fetcher: moved }, new AbortController().signal, 5000)).rejects.toMatchObject({ kind: 'transport' });
    for (const number of ['', 'AB', 'ABCDEF', 'XT10009908,XT10009909', 'x'.repeat(41)]) {
      expect(() => normalizeNextSlsNumber(number, 'Example Tenant'), number).toThrow(expect.objectContaining({ kind: 'invalid_input' }));
    }
  });
});
