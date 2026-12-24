import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { carrierTrackingNumber } from '../../core/detection/index.js';
import { classifyWording } from '../../core/status/index.js';
import { viewerText } from '../../testing/viewerText.js';
import { normalizeNextSlsNumber, parseNextSlsReply, readNextSls, type NextSlsTenant } from './nextsls.js';
import { NEXTSLS_CARRIERS } from './number.js';

// The reply a NextSLS tenant gave for a client's reference, archived at
// https://web.archive.org/web/20260403190709/https://gzxtgs.nextsls.com/tracking/app?inajax=1&tracking_number=XTSE2601-552
const found = readFileSync(new URL('./fixtures/found.json', import.meta.url), 'utf8');
// The reply a tenant's page on the shared trace tracker gave for the delivery carrier's number, archived at
// https://web.archive.org/web/20261122153310/https://tracking.nextsls.com/rest/trace/tracking/lists?app=642e7f7573f04222943d090e&number=1ZH870646813349738
const traced = readFileSync(new URL('./fixtures/trace-found.json', import.meta.url), 'utf8');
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
    expect(result).toMatchObject({ destination_country: 'FR', receiver_address: '67120' });
    expect(viewerText(result)).not.toContain('67120');
    expect(result).not.toHaveProperty('delivery_tracking_number');
    expect(parseNextSlsReply(found, 'XT10009908', tenant).canonical_tracking_number).toBeUndefined();
  });

  it('reads the shared trace tracker\'s reply by the delivery carrier\'s number, the reference or the id', async () => {
    const result = parseNextSlsReply(traced, '1ZH870646813349738', tenant);
    expect(result.events?.slice(0, 2).map(({ local_time, description, location }) => [local_time, description, location])).toEqual([
      ['2026-11-18T18:35:02', '阿拉山口', undefined],
      ['2026-11-16T18:30:59', '天山', undefined],
    ]);
    expect(result.events?.slice(-3).map(({ local_time, description, location }) => [local_time, description, location])).toEqual([
      ['2026-10-29T17:42:36', '深圳集散中心 已收货', 'CN'],
      ['2026-10-29T11:55:38', 'Shipper created a label, UPS has not received the package yet.', 'BE'],
      ['2026-10-29T09:45:11', '已下单', undefined],
    ]);
    // The platform's own rows give the stage the forwarder's typed ones do not: shipped, not the delivery carrier's label.
    expect(result.events?.filter((event) => event.stage_source === 'carrier_map').map(({ description, stage }) => [description, stage])).toEqual([
      ['已发运', 'in_transit'], ['深圳集散中心 发往 重庆', 'in_transit'], ['深圳集散中心 已收货', 'accepted'], ['已下单', 'registered'],
    ]);
    expect(result).toMatchObject({ status: 'in_transit', current_stage: 'in_transit', current_stage_source: 'carrier_map',
      last_update_local: '2026-11-18T18:35:02', canonical_tracking_number: '26282420' });
    expect(result.receiver_address).toBe('92150');
    expect(viewerText(result)).not.toContain('92150');
    expect(parseNextSlsReply(traced, '2806414450', tenant).canonical_tracking_number).toBe('26282420');
    expect(parseNextSlsReply(traced, '26282420', tenant).canonical_tracking_number).toBeUndefined();
    expect(() => parseNextSlsReply(traced, 'UPS1ZH870646813349738', tenant)).toThrow(expect.objectContaining({ kind: 'indeterminate' }));

    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(new Response(traced, { headers: { 'content-type': 'application/json' } }));
    const shared = { ...tenant, origin: 'https://tracking.nextsls.com', app: '642e7f7573f04222943d090e' };
    await expect(readNextSls('1ZH870646813349738', shared, { fetcher }, new AbortController().signal, 5000)).resolves.toMatchObject({ status: 'in_transit' });
    expect(fetcher.mock.calls.map(([url, init]) => [String(url), (init?.headers as Record<string, string>).Referer])).toEqual([[
      'https://tracking.nextsls.com/rest/trace/tracking/lists?app=642e7f7573f04222943d090e&number=1ZH870646813349738',
      'https://tracking.nextsls.com/trace?app=642e7f7573f04222943d090e',
    ]]);
  });

  it('hands the parcel to the delivery carrier the reply names, when the number is one of its own', () => {
    const handed = (code: string, outer: string, country = '法国') => {
      const body = JSON.parse(traced) as { data: { shipment: Record<string, unknown> } };
      Object.assign(body.data.shipment, { outer_carrier_code: code, outer_carrier_tracking_number: outer, country });
      const { delivery_carrier, delivery_tracking_number, destination_country } = parseNextSlsReply(JSON.stringify(body), '2806414450', tenant);
      return [delivery_carrier, delivery_tracking_number, destination_country];
    };
    expect(parseNextSlsReply(traced, '2806414450', tenant)).toMatchObject({ destination_country: 'FR',
      delivery_carrier: 'ups', delivery_tracking_number: '1ZH870646813349738' });
    // Asked by the delivery carrier's number, the reply has no second one to give.
    expect(parseNextSlsReply(traced, '1ZH870646813349738', tenant)).not.toHaveProperty('delivery_tracking_number');
    expect(handed('DHL', 'DHL 0000000000', '澳大利亚')).toEqual(['dhl-express', '0000000000', 'AU']);
    // One of DPD's networks, which the digits do not tell: the number goes alone.
    expect(handed('DPD', 'DPD 05300000000001')).toEqual([undefined, '05300000000001', 'FR']);
    // A code the catalog does not know, a number the carrier does not issue, and none.
    expect(handed('SAMPLE', 'SAMPLE 1ZH870646813349738')).toEqual([undefined, undefined, 'FR']);
    expect(handed('UPS', 'UPS 12345678')).toEqual([undefined, undefined, 'FR']);
    expect(handed('', '', '未知')).toEqual([undefined, undefined, undefined]);
  });

  it('names the courier and the signer of the clauses its rows leave out', () => {
    const reply = JSON.parse(found) as { data: { shipment: { traces: unknown[] } } };
    reply.data.shipment.traces.unshift({ time: '2026-04-05 10:00:00', info: '快件已签收，签收人：张三 , FR' }, { time: '2026-04-05 08:00:00', info: '快件正在派送中，派送员：李四，电话：13800000000' });
    const result = parseNextSlsReply(JSON.stringify(reply), 'XTSE2601-552', tenant);
    expect(result).toMatchObject({ signed_by: '张三', courier_name: '李四', courier_phone: '13800000000' });
    expect(result.events!.slice(0, 2).map(({ description }) => description)).toEqual(['快件已签收', '快件正在派送中']);
    expect(viewerText(result)).not.toMatch(/张三|李四|13800000000/);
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
    // The tracker knows a client's reference by its hyphens.
    expect(normalizeNextSlsNumber('xtse2601-552', 'Example Tenant')).toBe('XTSE2601-552');
    expect(() => parseNextSlsReply(found, 'XTSE2601552', tenant)).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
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

  it('reaches every tenant\'s adapter with a client\'s reference whole, and no other carrier\'s', () => {
    expect(carrierTrackingNumber(' xtse2601-552 ', 'xiangtai')).toBe('XTSE2601-552');
    expect(carrierTrackingNumber('XT10009908', 'xiangtai')).toBe('XT10009908');
    expect(carrierTrackingNumber('xtse2601-552', 'ups')).toBe('XTSE2601552');
    const root = new URL('../', import.meta.url);
    const tenants = readdirSync(root).filter((id) => {
      const adapter = new URL(`${id}/adapter.ts`, root);
      return existsSync(adapter) && /from '(?:\.\.\/hosto)?\.?\/nextsls\.js'/.test(readFileSync(adapter, 'utf8'));
    });
    expect([...NEXTSLS_CARRIERS].sort()).toEqual(tenants.sort());
  });
});
