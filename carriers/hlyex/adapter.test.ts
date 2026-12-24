import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { viewerText } from '../../testing/viewerText.js';
import { adapter, HLYEX_TRACK, HlyexTracker, hlyexLookupUrl, hlyexText, normalizeHlyexNumber, parseHlyex } from './adapter.js';
import { hlyexJson } from './parser.js';
import { hlyexCodeStage, statusMap } from './status.js';
import numbers from './numbers.json' with { type: 'json' };

const NUMBER = numbers.records[0]!.number;
const UNKNOWN = '100009999417';
type Fixture = 'in-transit' | 'not-found';
type Row = Record<string, unknown>;
const text = (name: Fixture) => readFileSync(new URL(`./fixtures/${name}.json`, import.meta.url), 'utf8');
const json = (name: Fixture) => JSON.parse(text(name)) as { data: Row[] };
const response = (body: BodyInit, init: ResponseInit = {}) => new Response(body,
  { status: 200, headers: { 'content-type': 'application/json; charset=utf-8' }, ...init });

describe('Haolaiyun tracking lookup', () => {
  it('asks the tracking service for the whole waybill through the supplied transport', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(response(text('in-transit')));
    const recorder = { ...NOOP_RECORDER, step: vi.fn(), lookup: vi.fn() };
    const spaced = `${NUMBER.slice(0, 4)} ${NUMBER.slice(4, 8)}-${NUMBER.slice(8)}`;
    const result = await new HlyexTracker({ fetcher, recorder, userAgent: 'SyntheticHost/1.0' }).fetch(spaced, { budgetMs: 5000 });
    expect(result).toMatchObject({ current_stage: 'in_transit' });
    expect(fetcher).toHaveBeenCalledOnce();
    const [url, init] = fetcher.mock.calls[0]!;
    expect(String(url)).toBe(hlyexLookupUrl(NUMBER));
    expect(String(url)).toBe(`${HLYEX_TRACK}?Awbno=${NUMBER}`);
    expect(init).toMatchObject({ method: 'POST', redirect: 'manual', signal: expect.any(AbortSignal), body: '{}',
      headers: { 'Content-Type': 'application/json;charset=UTF-8', 'User-Agent': 'SyntheticHost/1.0' } });
    expect(recorder.step).toHaveBeenCalledWith(expect.objectContaining({ carrier: 'hlyex', step: 'direct', outcome: 'ok' }));
  });

  it('reads the test number on its wall clocks, at the branch that wrote each row', () => {
    const result = parseHlyex(json('in-transit'), NUMBER);
    expect(result).toEqual({ status: 'in_transit', current_stage: 'in_transit', current_stage_source: 'carrier_map',
      last_status_text: '货物已由[肇庆分公司]配载，准备送往[漳州]', last_update: null, last_update_local: '2026-09-07T10:35:43',
      expected_delivery: null, events: [
        { local_time: '2026-09-07T10:35:43', location: '肇庆分公司', description: '货物已由[肇庆分公司]配载，准备送往[漳州]',
          provider_code: '配载', stage: 'in_transit', stage_source: 'carrier_map' },
        { local_time: '2026-08-07T10:42:35', location: '肇庆分公司', description: `货物已揽收,运单号(${NUMBER})`,
          provider_code: '揽收', stage: 'accepted', stage_source: 'carrier_map' },
      ] });
    expect(JSON.stringify(result)).not.toMatch(/某某|Inuser|CreateBy/);
  });

  it('reads a row of a kind the map has not seen by its sentence, with who signed and without the people and phones it names', () => {
    const payload = json('in-transit');
    const latest = payload.data[0]!;
    payload.data.unshift({ ...latest, Fdate: '2026-09-09 15:20:00', StateType: '签收', Area: '漳州分公司', City: '漳州',
      State: '货物已签收，签收人：某某，派送员：某某（13800000000）' }, { ...latest });
    const result = parseHlyex(payload, NUMBER);
    expect(result.events).toHaveLength(3);
    expect(result.events![0]).toMatchObject({ location: '漳州分公司', description: '货物已签收', provider_code: '签收', stage: 'delivered' });
    expect(result).toMatchObject({ status: 'delivered', current_stage: 'delivered', signed_by: '某某' });
    payload.data[0]!.SignName = '示例收件人';
    const signed = parseHlyex(payload, NUMBER);
    expect(signed).toMatchObject({ signed_by: '示例收件人' });
    expect(viewerText(signed)).not.toMatch(/某某|示例收件人|13800000000/);
    expect(parseHlyex({ ...payload, data: payload.data.slice(1).map((row) => ({ ...row, SignName: '示例收件人' })) }, NUMBER)).not.toHaveProperty('signed_by');
    expect(hlyexText('货物已到达[漳州分公司]，司机：某某 13800000000', NUMBER)).toBe('货物已到达[漳州分公司]');
    expect(hlyexText(`货物已揽收,运单号(${NUMBER})`, NUMBER)).toBe(`货物已揽收,运单号(${NUMBER})`);
    expect(hlyexText('货物已揽收,运单号(100002465527)', NUMBER)).toBe('货物已揽收,运单号');
  });

  it('reads the empty answer as not found and anything else as a failure, never as not found', async () => {
    expect(() => parseHlyex(json('not-found'), UNKNOWN)).toThrow(expect.objectContaining({ kind: 'not_found' }));
    expect(() => parseHlyex(json('in-transit'), UNKNOWN)).toThrow(expect.objectContaining({ kind: 'schema' }));
    expect(() => parseHlyex(hlyexJson(text('in-transit').replace('"Fdate":"2026-09-07 10:35:43"', '"Fdate":"2026-09-31 10:35:43"')), NUMBER))
      .toThrow(expect.objectContaining({ kind: 'schema' }));
    expect(() => parseHlyex({ State: false, Errcode: '1', Errmsg: '系统繁忙', data: null }, NUMBER))
      .toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    expect(() => parseHlyex({ State: true, Errcode: '0' }, NUMBER)).toThrow(expect.objectContaining({ kind: 'schema' }));
    const blank = json('in-transit');
    for (const row of blank.data) row.State = '司机电话 13800000000';
    expect(() => parseHlyex(blank, NUMBER)).toThrow(expect.objectContaining({ name: 'NoHistoryError' }));
    const lookup = (body: BodyInit, init?: ResponseInit) => new HlyexTracker({ fetcher: vi.fn<typeof fetch>().mockResolvedValue(response(body, init)) })
      .fetch(NUMBER, { budgetMs: 5000 });
    await expect(new HlyexTracker({ fetcher: vi.fn<typeof fetch>().mockResolvedValue(response(text('not-found'))) })
      .fetch(UNKNOWN, { budgetMs: 5000 })).rejects.toMatchObject({ kind: 'not_found' });
    await expect(lookup(text('in-transit'), { status: 404 })).rejects.toMatchObject({ kind: 'transport' });
    await expect(lookup('', { status: 302, headers: { Location: 'https://www.hlyex.com/' } })).rejects.toMatchObject({ kind: 'transport' });
    await expect(lookup('<html><title>Just a moment...</title></html>')).rejects.toMatchObject({ kind: 'challenge' });
    await expect(lookup('<html>maintenance</html>')).rejects.toMatchObject({ kind: 'schema' });
    await expect(lookup('', { status: 429, headers: { 'retry-after': '7' } })).rejects.toMatchObject({ kind: 'rate_limited' });
  });

  it('accepts a waybill shape only, without a request', async () => {
    expect(normalizeHlyexNumber(` ${NUMBER} `)).toBe(NUMBER);
    for (const number of ['10000', 'ABCDEFGHIJ', '1'.repeat(31), '1000/02465526', '']) {
      expect(() => normalizeHlyexNumber(number)).toThrow(expect.objectContaining({ kind: 'invalid_input' }));
    }
    const fetcher = vi.fn<typeof fetch>();
    await expect(new HlyexTracker({ fetcher }).fetch('10000')).rejects.toMatchObject({ kind: 'invalid_input' });
    expect(fetcher).not.toHaveBeenCalled();
    const controller = new AbortController();
    controller.abort();
    await expect(new HlyexTracker({ fetcher }).fetch(NUMBER, { signal: controller.signal })).rejects.toThrow();
    expect(fetcher).not.toHaveBeenCalled();
    expect(adapter({ fetcher, recorder: NOOP_RECORDER } as never)).toMatchObject({ id: 'hlyex', steps: ['direct', 'retry'], recordsSteps: true });
  });

  it('maps the row kinds it has seen and leaves the others to their sentences', () => {
    expect(hlyexCodeStage('揽收')).toBe('accepted');
    expect(hlyexCodeStage('配载')).toBe('in_transit');
    expect(hlyexCodeStage('签收')).toBeUndefined();
    expect(statusMap.stage('配载', '货物已由[某分公司]配载，准备送往[某地]')).toBe('in_transit');
    expect(statusMap.stage(null, '货物已揽收')).toBeUndefined();
    expect(statusMap.gaps).toEqual([]);
  });
});
