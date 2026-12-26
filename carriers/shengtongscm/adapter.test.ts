import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { statusMapAnswer } from '../../core/catalog/statusMaps.js';
import { detectCarrierMatch } from '../../core/detection/index.js';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { adapter, shengtongLookupUrl, ShengtongTracker } from './adapter.js';
import { normalizeShengtongNumber, parseShengtong } from './parser.js';
import { shengtongStage, statusMap } from './status.js';
import { viewerText } from '../../testing/viewerText.js';
import numbers from './numbers.json' with { type: 'json' };
import statuses from './statuses.json' with { type: 'json' };

const NUMBER = numbers.records[0]!.number;
const CORE = NUMBER.slice(-8);
const UNKNOWN = 'ST9999999917';
const delivered = (): unknown[] => JSON.parse(readFileSync(new URL('./fixtures/delivered.json', import.meta.url), 'utf8'));
const response = (body: string, init: ResponseInit = {}) => new Response(body,
  { status: 200, headers: { 'content-type': 'application/json; charset=utf-8' }, ...init });
const row = (time: string, type: string, place = '', barcode = CORE) => ({ ID: 'X', BARCODE: barcode, SCAN_TIME: time, SCAN_TYPE: type,
  SCAN_ORG_NAME: place, ETA: null, OUTREASON: '', LOCAL_CARRIER: null, LOCAL_NUMBER: null });

describe('Shengtong International tracking lookup', () => {
  it('asks the tracking page\'s lookup for the whole number through the supplied transport', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(response(JSON.stringify(delivered())));
    const recorder = { ...NOOP_RECORDER, step: vi.fn(), lookup: vi.fn() };
    const result = await new ShengtongTracker({ fetcher, recorder, userAgent: 'SyntheticHost/1.0' })
      .fetch(` ${NUMBER.slice(0, 4)}-${NUMBER.slice(4)} `.toLowerCase(), { budgetMs: 5000 });
    expect(result.events).toHaveLength(10);
    expect(fetcher).toHaveBeenCalledOnce();
    const [url, init] = fetcher.mock.calls[0]!;
    expect(String(url)).toBe(`http://stilexpress.com.cn/AllTrack/Track?barCode=${NUMBER}`);
    expect(String(url)).toBe(shengtongLookupUrl(NUMBER));
    expect(init).toMatchObject({ method: 'GET', redirect: 'manual', signal: expect.any(AbortSignal), headers: { 'User-Agent': 'SyntheticHost/1.0' } });
    expect(recorder.step).toHaveBeenCalledWith(expect.objectContaining({ carrier: 'shengtongscm', step: 'direct', outcome: 'ok' }));
  });

  it('reads the sample newest first, placeholder clocks as dates, with its signer', () => {
    const result = parseShengtong(delivered(), NUMBER);
    const scan = (local: string, type: string, stage: string, location?: string) => ({ local_time: local, ...(location ? { location } : {}),
      description: type, provider_code: type, stage, stage_source: 'carrier_map' });
    expect(result).toEqual({ status: 'delivered', current_stage: 'delivered', current_stage_source: 'carrier_map',
      last_status_text: '签收', last_update: null, last_update_local: '2026-10-30T11:26:37', expected_delivery: null, signed_by: '张三', events: [
        scan('2026-10-30T11:26:37', '签收', 'delivered', '金边仓'),
        scan('2026-10-29T11:45:55', '签收', 'delivered', '金边仓'),
        scan('2026-10-23T08:52:36', '到柜', 'in_transit', '金边仓'),
        scan('2026-10-22T22:48:00', '进口放行', 'in_transit', '柬埔寨口岸'),
        { local_time: '2026-10-22', description: '预计清关', location: '柬埔寨', provider_code: '预计清关' },
        scan('2026-10-21', '运输中', 'in_transit', '越南'),
        scan('2026-10-20', '出口放行', 'in_transit', '中国口岸'),
        scan('2026-10-18', '出口报关', 'customs', '中国口岸'),
        scan('2026-10-17', '发柜', 'in_transit', '广州仓'),
        scan('2026-10-15T14:24:31', '制单', 'registered', '广州仓'),
      ] });
    expect(viewerText(result)).not.toContain('张三');
    expect(JSON.stringify(result)).not.toMatch(/KG|签收人|STIL/);
  });

  it('reads the signer from a signing scan\'s note, and nothing else in their place', () => {
    const noted = (signed: unknown, last = '签收') => parseShengtong([
      { ...row('2026/10/15 9:00:00', '制单', '广州仓'), OUTREASON: '12KG' }, { ...row('2026/10/20 9:00:00', '签收', '金边仓'), OUTREASON: signed },
      ...(last === '签收' ? [] : [row('2026/10/21 9:00:00', last, '金边仓')])], NUMBER);
    expect(noted('签收人：派送签收（样例甲）').signed_by).toBe('样例甲');
    expect(noted('签收人：派送签收(Sample Person) ').signed_by).toBe('Sample Person');
    for (const signed of ['签收人：派送签收()', '签收人：派送签收(本人)', '签收人：派送签收(13800000000)', 7, null, '12KG']) {
      expect(noted(signed), String(signed)).not.toHaveProperty('signed_by');
    }
    expect(noted('签收人：派送签收(样例甲)', '运输中')).not.toHaveProperty('signed_by');
    // The weight may be a whole load's.
    expect(noted(null)).not.toHaveProperty('weight_kg');
  });

  it('keeps the later row first on equal clocks, and a type the map does not know by the shared wording rules', () => {
    const result = parseShengtong([row('2026/10/15 9:00:00', '制单', '广州仓'), row('2026/10/15 9:00:00', '装柜', '广州仓 装柜'),
      row('2026/11/2 10:05:00', '已签收')], `ST${CORE}`);
    expect(result.events!.map((event) => [event.local_time, event.description, event.location, event.stage])).toEqual([
      ['2026-11-02T10:05:00', '已签收', undefined, 'delivered'],
      ['2026-10-15T09:00:00', '装柜', '广州仓', 'in_transit'],
      ['2026-10-15T09:00:00', '制单', '广州仓', 'registered'],
    ]);
    expect(result.events![0]).toMatchObject({ stage_source: 'wording:language' });
  });

  it('reads the tracker\'s empty answer as not found and anything else as a failure, never as not found', async () => {
    expect(() => parseShengtong([], UNKNOWN)).toThrow(expect.objectContaining({ kind: 'not_found' }));
    expect(() => parseShengtong(delivered(), UNKNOWN)).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    expect(() => parseShengtong([row('2026/10/15 9:00:00', '制单', '', '34038255')], NUMBER)).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    expect(() => parseShengtong({ rows: [] }, NUMBER)).toThrow(expect.objectContaining({ kind: 'schema' }));
    expect(() => parseShengtong([null], NUMBER)).toThrow(expect.objectContaining({ kind: 'schema' }));
    expect(() => parseShengtong([row('2026-10-15 09:00:00', '制单')], NUMBER)).toThrow(expect.objectContaining({ kind: 'schema' }));
    expect(() => parseShengtong([row('2026/2/30 9:00:00', '制单')], NUMBER)).toThrow(expect.objectContaining({ kind: 'schema' }));
    expect(() => parseShengtong([row('2026/10/15 9:00:00', '')], NUMBER)).toThrow(expect.objectContaining({ kind: 'schema' }));
    const lookup = (body: string, init?: ResponseInit) => new ShengtongTracker({ fetcher: vi.fn<typeof fetch>().mockResolvedValue(response(body, init)) })
      .fetch(UNKNOWN, { budgetMs: 5000 });
    await expect(lookup('[]')).rejects.toMatchObject({ kind: 'not_found' });
    await expect(lookup('\uFEFF[]')).rejects.toMatchObject({ kind: 'not_found' });
    await expect(lookup('<html><title>Error</title></html>')).rejects.toMatchObject({ kind: 'schema' });
    await expect(lookup('[]', { status: 500 })).rejects.toMatchObject({ kind: 'transport' });
    await expect(lookup('', { status: 302, headers: { Location: 'http://stilexpress.com.cn/' } })).rejects.toMatchObject({ kind: 'transport' });
    await expect(lookup('<html><title>Just a moment...</title></html>', { status: 403 })).rejects.toMatchObject({ kind: 'challenge' });
    await expect(lookup('<html><title>Just a moment...</title><script>_cf_chl_opt={}</script></html>')).rejects.toMatchObject({ kind: 'challenge' });
    await expect(lookup('', { status: 429, headers: { 'retry-after': '7' } })).rejects.toMatchObject({ kind: 'rate_limited' });
  });

  it('accepts ST and ten digits, ST and the core, or the core alone, without a request otherwise', async () => {
    expect(normalizeShengtongNumber(NUMBER.toLowerCase())).toBe(NUMBER);
    expect(normalizeShengtongNumber(`ST${CORE}`)).toBe(`ST${CORE}`);
    expect(normalizeShengtongNumber(CORE)).toBe(CORE);
    for (const number of ['ST103403825', 'ST10340382545', 'XX1034038254', `${NUMBER},${UNKNOWN}`, '']) {
      expect(() => normalizeShengtongNumber(number)).toThrow(expect.objectContaining({ kind: 'invalid_input' }));
    }
    const fetcher = vi.fn<typeof fetch>();
    await expect(new ShengtongTracker({ fetcher }).fetch(`${NUMBER}&x=1`)).rejects.toMatchObject({ kind: 'invalid_input' });
    const controller = new AbortController();
    controller.abort();
    await expect(new ShengtongTracker({ fetcher }).fetch(NUMBER, { signal: controller.signal })).rejects.toThrow();
    expect(fetcher).not.toHaveBeenCalled();
    expect(adapter({ fetcher, recorder: NOOP_RECORDER } as never)).toMatchObject({ id: 'shengtongscm', steps: ['direct', 'retry'], recordsSteps: true });
  });

  it('keeps the stage before the clearance a scan only announces', () => {
    const result = parseShengtong([row('2026/10/21 9:00:00', '运输中', '越南'), row('2026/10/22 9:00:00', '预计清关', '柬埔寨')], NUMBER);
    expect(result).toMatchObject({ current_stage: 'in_transit', current_stage_source: 'carrier_map' });
    expect(statusMapAnswer({ carrier: 'shengtongscm', providerCode: '预计清关', description: '预计清关' })).toEqual({ kind: 'intentional_gap', note: expect.stringContaining('keeps the stage of the scan before it') });
  });

  it('offers Shengtong for no number shape', () => {
    for (const record of numbers.records) expect(detectCarrierMatch(record.number).candidates).not.toContain('shengtongscm');
  });

  it('maps each scan type in statuses.json, else by the shared wording rules', () => {
    for (const entry of statuses.entries) expect(statusMap.stage(entry.code, entry.wording), entry.code).toBe(entry.stage ?? undefined);
    expect(statusMap.stage('新状态', '新状态')).toBeUndefined();
    expect(statusMap.stage(null, '签收')).toBeUndefined();
    expect(shengtongStage('已签收')).toMatchObject({ stage: 'delivered' });
    expect(shengtongStage('已入仓')).toBeNull();
  });
});
