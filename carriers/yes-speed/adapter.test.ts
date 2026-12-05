import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { carrierIdFromName } from '../../core/catalog/hints.js';
import { detectCarrierMatch } from '../../core/detection/index.js';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { adapter, YES_SPEED_API, YesSpeedTracker, yesSpeedUrl } from './adapter.js';
import { normalizeYesSpeedNumber, parseYesSpeed } from './parser.js';
import { statusMap } from './status.js';

// Made-up numbers: the synthetic shipment's, and the one the live not-found reply was asked for.
const NUMBER = 'YS2612000017';
const UNKNOWN = 'YS20261205999';
type Name = 'found' | 'not-found';
const raw = (name: Name) => readFileSync(new URL(`./fixtures/${name}.json`, import.meta.url), 'utf8');
type Row = Record<string, unknown>;
interface Reply { code: unknown; msg?: unknown; data: { trackList: (Row & { trackItemList: Row[] })[] } }
const fixture = (name: Name) => JSON.parse(raw(name)) as Reply;
const changed = (change: (reply: Reply) => void) => { const reply = fixture('found'); change(reply); return reply; };
const response = (body: string, init: ResponseInit = {}) => new Response(body,
  { status: 200, headers: { 'content-type': 'application/json' }, ...init });

describe('Yes-speed numbers', () => {
  it('takes the company’s names and claims no shape', () => {
    for (const name of ['Yes-speed', '元速航空', '广东横琴元速跨境物流有限公司']) expect(carrierIdFromName(name), name).toBe('yes-speed');
    expect(detectCarrierMatch(NUMBER).candidates ?? []).not.toContain('yes-speed');
  });
});

describe('Yes-speed tracking lookup', () => {
  it('asks the tracker’s lookup for the whole number, without a session', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(response(raw('found')));
    const recorder = { ...NOOP_RECORDER, step: vi.fn(), lookup: vi.fn() };
    const result = await new YesSpeedTracker({ fetcher, recorder, userAgent: 'SyntheticHost/1.0' }).fetch(' ys-2612 000017 ', { budgetMs: 5000 });
    expect(result.current_stage).toBe('delivered');
    expect(fetcher).toHaveBeenCalledOnce();
    const [url, init] = fetcher.mock.calls[0]!;
    expect(String(url)).toBe(`${YES_SPEED_API}?codes=${NUMBER}`);
    expect(yesSpeedUrl(NUMBER)).toBe(String(url));
    expect(init).toMatchObject({ redirect: 'manual', signal: expect.any(AbortSignal), headers: { 'User-Agent': 'SyntheticHost/1.0' } });
    const headers = Object.keys((init as RequestInit).headers as Record<string, string>).map((key) => key.toLowerCase());
    expect(headers).not.toContain('cookie');
    expect(recorder.step).toHaveBeenCalledWith(expect.objectContaining({ carrier: 'yes-speed', step: 'direct', outcome: 'ok' }));
  });

  it('reads the record’s rows on their wall clocks, newest first, and its group as the status', () => {
    const result = parseYesSpeed(fixture('found'), NUMBER);
    expect(result).toMatchObject({ status: 'delivered', current_stage: 'delivered', current_stage_source: 'carrier_map', provider_code: 'DELIVERED',
      last_status_text: 'Entregado', last_update: null, last_update_local: '2026-10-06T16:45:00', expected_delivery: null, destination_country: 'MX' });
    expect(result.events!.map(({ local_time: local, description, location, provider_code: code, stage }) => [local, description, location, code, stage])).toEqual([
      ['2026-10-06T16:45:00', 'Entregado', 'Ciudad de México', 'DELIVERED', 'delivered'],
      ['2026-10-05T08:30:00', '派送中', 'Ciudad de México', 'DISPATCH', 'out_for_delivery'],
      ['2026-10-03T11:20:00', '清关完成', 'Ciudad de México', 'CUSTOMS', 'customs'],
      ['2026-09-29T23:40:00', '航班已起飞', '香港', 'AIRPORT', 'in_transit'],
      ['2026-09-27T10:05:00', '货物已入仓', '深圳', 'HUB', undefined],
    ]);
    expect(result.events!.every((event) => event.local_time && !event.time)).toBe(true);
    expect(JSON.stringify(result)).not.toMatch(/example\.invalid|Liberado/);
  });

  it('stages by the rows when the group names no stage', () => {
    const warned = parseYesSpeed(changed((reply) => { reply.data.trackList[0]!.groupCode = 'WARNING'; }), NUMBER);
    expect(warned).toMatchObject({ status: 'delivered', provider_code: 'WARNING' });
    const moving = parseYesSpeed(changed((reply) => { reply.data.trackList[0]!.groupCode = 'IN_TRANSIT'; reply.data.trackList[0]!.trackItemList.splice(2, 1); }), NUMBER);
    expect(moving).toMatchObject({ current_stage: 'in_transit', last_status_text: '派送中' });
    const listed = parseYesSpeed(changed((reply) => { reply.data.trackList[0]!.groupCode = 'PRECESSING'; reply.data.trackList[0]!.trackItemList = []; }), NUMBER);
    expect(listed).toMatchObject({ current_stage: 'registered', summary_only: true, last_status_text: 'Entregado', events: [] });
    expect(() => parseYesSpeed(changed((reply) => { reply.data.trackList[0]!.groupCode = 'WARNING'; reply.data.trackList[0]!.trackItemList = []; }), NUMBER))
      .toThrow(expect.objectContaining({ name: 'NoHistoryError' }));
  });

  it('reads only the one record whose number is the whole number asked', () => {
    expect(() => parseYesSpeed(fixture('found'), UNKNOWN)).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    expect(() => parseYesSpeed(fixture('found'), 'YS261200001')).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    expect(() => parseYesSpeed(fixture('not-found'), NUMBER)).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    expect(() => parseYesSpeed(changed((reply) => { reply.data.trackList.push(reply.data.trackList[0]!); }), NUMBER))
      .toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    const other = changed((reply) => { reply.data.trackList.unshift({ ...reply.data.trackList[0]!, hawbCode: 'YS2612000025', groupCode: 'NOT_FOUNT', trackItemList: [] }); });
    expect(parseYesSpeed(other, NUMBER)).toMatchObject({ current_stage: 'delivered' });
  });

  it('reads only the record’s NOT_FOUNT group as not found, anything else as a failure', async () => {
    expect(() => parseYesSpeed(fixture('not-found'), UNKNOWN)).toThrow(expect.objectContaining({ kind: 'not_found' }));
    expect(() => parseYesSpeed(changed((reply) => { reply.data.trackList[0]!.groupCode = 'NOT_FOUNT'; }), NUMBER))
      .toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    expect(() => parseYesSpeed({ code: 500, msg: '系统异常' }, NUMBER)).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    expect(() => parseYesSpeed({ code: 200, data: { trackList: [] } }, NUMBER)).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    expect(() => parseYesSpeed(null, NUMBER)).toThrow(expect.objectContaining({ kind: 'schema' }));
    expect(() => parseYesSpeed({ code: 200, data: null }, NUMBER)).toThrow(expect.objectContaining({ kind: 'schema' }));
    expect(() => parseYesSpeed(changed((reply) => { reply.data.trackList[0]!.trackItemList[0]!.occurDate = '2026-02-30 09:10:00'; }), NUMBER))
      .toThrow(expect.objectContaining({ kind: 'schema' }));
    expect(() => parseYesSpeed(changed((reply) => { reply.data.trackList[0]!.trackItemList[0]!.description = []; }), NUMBER))
      .toThrow(expect.objectContaining({ kind: 'schema' }));
    expect(() => parseYesSpeed(changed((reply) => { reply.data.trackList[0]!.groupCode = 'delivered ok'; }), NUMBER))
      .toThrow(expect.objectContaining({ kind: 'schema' }));
    const lookup = (body: string, init?: ResponseInit) => new YesSpeedTracker({ fetcher: vi.fn<typeof fetch>().mockResolvedValue(response(body, init)) })
      .fetch(UNKNOWN, { budgetMs: 5000 });
    await expect(lookup(raw('not-found'))).rejects.toMatchObject({ kind: 'not_found' });
    await expect(lookup(raw('not-found'), { status: 302, headers: { location: '/' } })).rejects.toMatchObject({ kind: 'transport' });
    await expect(lookup('{"msg":"not found"}', { status: 404 })).rejects.toMatchObject({ kind: 'transport' });
    await expect(lookup('<html><title>403 Forbidden</title></html>', { status: 403 })).rejects.toMatchObject({ kind: 'challenge' });
    await expect(lookup('<!DOCTYPE html><html><title>元速客户端</title></html>')).rejects.toMatchObject({ kind: 'challenge' });
    await expect(lookup('{"code":200,')).rejects.toMatchObject({ kind: 'schema' });
    await expect(lookup('', { status: 502 })).rejects.not.toMatchObject({ kind: 'not_found' });
    await expect(lookup('', { status: 429, headers: { 'retry-after': '7' } })).rejects.toMatchObject({ kind: 'rate_limited' });
  });

  it('retries only a request that fails to reach the site', async () => {
    const flaky = vi.fn<typeof fetch>().mockRejectedValueOnce(new TypeError('synthetic network'))
      .mockResolvedValueOnce(response(raw('found')));
    await expect(new YesSpeedTracker({ fetcher: flaky }).fetch(NUMBER, { budgetMs: 5000 })).resolves.toMatchObject({ current_stage: 'delivered' });
    expect(flaky).toHaveBeenCalledTimes(2);
    const missing = vi.fn<typeof fetch>().mockResolvedValue(response(raw('not-found')));
    await expect(new YesSpeedTracker({ fetcher: missing }).fetch(UNKNOWN, { budgetMs: 5000 })).rejects.toMatchObject({ kind: 'not_found' });
    expect(missing).toHaveBeenCalledOnce();
  });

  it('refuses what is no tracking number without a request', async () => {
    expect(normalizeYesSpeedNumber('ys-2612-000017')).toBe(NUMBER);
    for (const number of ['1', 'YS', 'YS123', `${NUMBER},${UNKNOWN}`, 'https://example.invalid/x', '9'.repeat(41)]) {
      expect(() => normalizeYesSpeedNumber(number), number).toThrow(expect.objectContaining({ kind: 'invalid_input' }));
    }
    const fetcher = vi.fn<typeof fetch>();
    await expect(new YesSpeedTracker({ fetcher }).fetch('1')).rejects.toMatchObject({ kind: 'invalid_input' });
    expect(fetcher).not.toHaveBeenCalled();
    expect(adapter({ fetcher, recorder: NOOP_RECORDER } as never)).toMatchObject({ id: 'yes-speed', steps: ['direct', 'retry'], recordsSteps: true });
  });

  it('recognizes by the same lookup, and stages its groups and rail nodes by its own map', async () => {
    const known = vi.fn<typeof fetch>().mockResolvedValue(response(raw('found')));
    await expect(adapter({ fetcher: known, recorder: NOOP_RECORDER } as never).recognize!(NUMBER)).resolves.toMatchObject({ known: true });
    const unknown = vi.fn<typeof fetch>().mockResolvedValue(response(raw('not-found')));
    await expect(adapter({ fetcher: unknown, recorder: NOOP_RECORDER } as never).recognize!(UNKNOWN)).resolves.toEqual({ known: false });
    expect(statusMap.stage('RETURNED_BACK', '')).toBe('returned');
    expect(statusMap.stage('WARNING', '')).toBeUndefined();
    expect(statusMap.gaps.map(({ code }) => code)).toEqual(['WARNING']);
  });
});
