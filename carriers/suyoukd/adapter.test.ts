import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { detectCarrierMatch } from '../../core/detection/index.js';
import { normalizeStatusWording } from '../../core/status/statusMap.js';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { KDFEI_API, KdfeiTracker, normalizeKdfeiNumber, parseKdfei } from '../ztcce/kdfei.js';
import { adapter, SUYOU } from './adapter.js';
import { statusMap } from './status.js';
import numbers from './numbers.json' with { type: 'json' };
import statuses from './statuses.json' with { type: 'json' };

const WAYBILL = numbers.records[0]!.number;
const UNKNOWN = 'SY00000000';
const READ_AT = Date.parse('2026-11-29T12:00:00Z');
type Row = { context: string; createtime: string; state: string; expresscode: string };
type Reply = Record<string, unknown> & { state: number; pkval: string; startcity: string; expresscom: string; expressid: string; list: Row[] };
const text = readFileSync(new URL('./fixtures/cherry-hill.json', import.meta.url), 'utf8');
const json = () => JSON.parse(text) as Reply;
const response = (body: string, init: ResponseInit = {}) => new Response(body,
  { status: 200, headers: { 'content-type': 'text/html; charset=utf-8' }, ...init });

describe('Suyou International Express tracking lookup', () => {
  it('posts its tenant code and the whole number to the kdfei service through the supplied transport', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(response(text));
    const recorder = { ...NOOP_RECORDER, step: vi.fn(), lookup: vi.fn() };
    const result = await new KdfeiTracker(SUYOU, { fetcher, recorder, userAgent: 'SyntheticHost/1.0' })
      .fetch(` ${WAYBILL.toLowerCase()} `, { budgetMs: 5000 });
    expect(result.events).toHaveLength(1);
    expect(fetcher).toHaveBeenCalledOnce();
    const [url, init] = fetcher.mock.calls[0]!;
    expect(String(url)).toBe(KDFEI_API);
    expect(init).toMatchObject({ method: 'POST', redirect: 'manual', signal: expect.any(AbortSignal), headers: {
      'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8', Origin: 'https://suyoukd.com',
      Referer: `https://suyoukd.com/index.php?order=${WAYBILL}`, 'User-Agent': 'SyntheticHost/1.0' } });
    expect(Object.fromEntries(new URLSearchParams(String(init!.body)))).toEqual({ param: 'ak', searchkey: WAYBILL });
    expect(recorder.step).toHaveBeenCalledWith(expect.objectContaining({ carrier: 'suyoukd', step: 'direct', outcome: 'ok' }));
  });

  it('reads the Cherry Hill warehouse\'s row on Eastern time and leaves out the platform\'s note that Yunda did not answer', () => {
    const result = parseKdfei(SUYOU, text, WAYBILL, READ_AT);
    expect(result).toMatchObject({ current_stage: 'accepted', current_stage_source: 'carrier_map',
      last_status_text: '美国纽约仓库已收件', last_update: '2024-11-13T17:26:37-05:00', last_update_local: '2024-11-13T17:26:37',
      expected_delivery: null, destination_country: 'CN', delivery_carrier: 'yunda', delivery_tracking_number: json().expressid });
    expect(result.events).toEqual([{ time: '2024-11-13T17:26:37-05:00', time_zone: 'America/New_York', time_zone_basis: 'place',
      local_time: '2024-11-13T17:26:37', description: '美国纽约仓库已收件', provider_code: '已揽收', stage: 'accepted',
      stage_source: 'carrier_map' }]);
    expect(JSON.stringify(result)).not.toMatch(/暂时无法查询/u);
  });

  it('reads the platform\'s note alone as no history, not as a scan', () => {
    const note = { ...json(), list: [json().list[0]!] };
    expect(() => parseKdfei(SUYOU, JSON.stringify(note), WAYBILL, READ_AT)).toThrow(expect.objectContaining({ name: 'NoHistoryError' }));
    expect(() => parseKdfei(SUYOU, JSON.stringify({ ...json(), list: [] }), WAYBILL, READ_AT))
      .toThrow(expect.objectContaining({ name: 'NoHistoryError' }));
  });

  it('reads an empty answer with HTTP 200 as not found and anything else as a failure, never as not found', async () => {
    expect(() => parseKdfei(SUYOU, '', UNKNOWN, READ_AT)).toThrow(expect.objectContaining({ kind: 'not_found' }));
    expect(() => parseKdfei(SUYOU, '{"state":0,"message":"查询失败"}', UNKNOWN, READ_AT)).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    expect(() => parseKdfei(SUYOU, text, 'SY24111144', READ_AT)).toThrow(expect.objectContaining({ kind: 'schema' }));
    expect(() => parseKdfei(SUYOU, '<html>Runtime Error</html>', WAYBILL, READ_AT)).toThrow(expect.objectContaining({ kind: 'schema' }));
    const lookup = (body: string, init?: ResponseInit) => new KdfeiTracker(SUYOU, { fetcher: vi.fn<typeof fetch>().mockResolvedValue(response(body, init)) })
      .fetch(UNKNOWN, { budgetMs: 5000 });
    await expect(lookup('')).rejects.toMatchObject({ kind: 'not_found' });
    await expect(lookup('', { status: 404 })).rejects.toMatchObject({ kind: 'transport' });
    await expect(lookup('<html><title>Just a moment...</title></html>')).rejects.toMatchObject({ kind: 'challenge' });
    await expect(lookup('', { status: 429, headers: { 'retry-after': '7' } })).rejects.toMatchObject({ kind: 'rate_limited' });
  });

  it('accepts letters and digits only, one number, without a request', async () => {
    expect(normalizeKdfeiNumber(SUYOU, WAYBILL.toLowerCase())).toBe(WAYBILL);
    const fetcher = vi.fn<typeof fetch>();
    await expect(new KdfeiTracker(SUYOU, { fetcher }).fetch('SY241&param=x')).rejects.toMatchObject({ kind: 'invalid_input' });
    expect(fetcher).not.toHaveBeenCalled();
    expect(adapter({ fetcher, recorder: NOOP_RECORDER } as never)).toMatchObject({ id: 'suyoukd', steps: ['direct', 'retry'], recordsSteps: true });
  });

  it('offers Suyou for no number shape', () => {
    for (const record of numbers.records) expect(detectCarrierMatch(record.number).candidates).not.toContain('suyoukd');
  });

  it('maps each state and text in statuses.json', () => {
    for (const entry of statuses.entries) expect(statusMap.stage(entry.code, normalizeStatusWording(entry.wording)), entry.wording).toBe(entry.stage);
  });
});
