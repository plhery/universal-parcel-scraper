import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { viewerText } from '../../testing/viewerText.js';
import { adapter, KYLM360_LOOKUP, Kylm360Tracker, kylm360LookupUrl, normalizeKylm360Number, parseKylm360 } from './adapter.js';
import { statusMap } from './status.js';
import numbers from './numbers.json' with { type: 'json' };

const NUMBER = numbers.records[0]!.number;
const UNKNOWN = 'ZZ0000000000XQ';
type Fixture = 'departed' | 'not-found';
const text = (name: Fixture) => readFileSync(new URL(`./fixtures/${name}.json`, import.meta.url), 'utf8');
const json = (name: Fixture) => JSON.parse(text(name)) as Record<string, unknown>;
const response = (body: BodyInit, init: ResponseInit = {}) => new Response(body,
  { status: 200, headers: { 'content-type': 'application/json' }, ...init });

describe('Kuaiyun Lianmeng tracking lookup', () => {
  it('asks the track page\'s service for the whole number through the supplied transport', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(response(text('departed')));
    const recorder = { ...NOOP_RECORDER, step: vi.fn(), lookup: vi.fn() };
    const spaced = `${NUMBER.slice(0, 4)} ${NUMBER.slice(4, 8)}-${NUMBER.slice(8)}`;
    const result = await new Kylm360Tracker({ fetcher, recorder, userAgent: 'SyntheticHost/1.0' }).fetch(spaced, { budgetMs: 5000 });
    expect(result).toMatchObject({ current_stage: 'in_transit', last_status_text: '上海网点发往昆山分拨中心' });
    expect(fetcher).toHaveBeenCalledOnce();
    const [url, init] = fetcher.mock.calls[0]!;
    expect(String(url)).toBe(kylm360LookupUrl(NUMBER));
    expect(String(url)).toBe(`${KYLM360_LOOKUP}?code=${NUMBER}`);
    expect(init).toMatchObject({ method: 'GET', redirect: 'manual', signal: expect.any(AbortSignal), headers: { 'User-Agent': 'SyntheticHost/1.0' } });
    expect(recorder.step).toHaveBeenCalledWith(expect.objectContaining({ carrier: 'kylm360', step: 'direct', outcome: 'ok' }));
  });

  it('reads the public sample newest first on wall clocks alone', () => {
    const result = parseKylm360(json('departed'), NUMBER);
    expect(result).toMatchObject({ status: 'in_transit', current_stage: 'in_transit', current_stage_source: 'carrier_map',
      last_status_text: '上海网点发往昆山分拨中心', last_update: null, last_update_local: '2023-05-30T23:47:50', expected_delivery: null });
    expect(result.events).toEqual([
      { local_time: '2023-05-30T23:47:50', description: '上海网点发往昆山分拨中心', stage: 'in_transit', stage_source: 'carrier_map' },
      { local_time: '2023-05-30T22:47:45', description: '上海网点已经开动', stage: 'in_transit', stage_source: 'carrier_map' },
    ]);
  });

  it('leaves out a clause that gives a contact and reads a repeated row once', () => {
    const payload = json('departed');
    const rows = payload.data as Record<string, unknown>[];
    payload.data = [rows[0], rows[0], { time: '2023-05-31 10:00:00', context: '已签收，签收人：某某，电话13800000000' }];
    const result = parseKylm360(payload, NUMBER);
    expect(result.events!.map((event) => event.description)).toEqual(['已签收', '上海网点已经开动']);
    // Who signed is a field of its own, not part of the wording.
    expect(result).toMatchObject({ current_stage: 'delivered', signed_by: '某某' });
    expect(viewerText(result)).not.toMatch(/某某/);
    expect(JSON.stringify(result)).not.toMatch(/13800000000/);
    payload.data = [rows[0], { time: '2023-05-31 08:00:00', context: '您的快件正在派件，派件员：某某，电话：13800000000' }];
    expect(parseKylm360(payload, NUMBER)).toMatchObject({ courier_name: '某某', courier_phone: '13800000000' });
  });

  it('reads the empty answer as not found and anything else as a failure, never as not found', async () => {
    expect(() => parseKylm360(json('not-found'), UNKNOWN)).toThrow(expect.objectContaining({ kind: 'not_found' }));
    expect(() => parseKylm360({ ...json('not-found'), success: false, code: 500 }, NUMBER)).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    expect(() => parseKylm360({ ...json('not-found'), code: 429 }, NUMBER)).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    const badClock = text('departed').replace('2023-05-30 23:47:50', '2023-05-32 23:47:50');
    expect(() => parseKylm360(JSON.parse(badClock), NUMBER)).toThrow(expect.objectContaining({ kind: 'schema' }));
    expect(() => parseKylm360({ success: true, code: 200, data: 'none' }, NUMBER)).toThrow(expect.objectContaining({ kind: 'schema' }));
    expect(() => parseKylm360({ success: true, code: 200, data: [{ time: '2023-05-30 22:47:45' }] }, NUMBER))
      .toThrow(expect.objectContaining({ kind: 'schema' }));
    expect(() => parseKylm360([], NUMBER)).toThrow(expect.objectContaining({ kind: 'schema' }));
    const lookup = (body: BodyInit, init?: ResponseInit) => new Kylm360Tracker({ fetcher: vi.fn<typeof fetch>().mockResolvedValue(response(body, init)) })
      .fetch(NUMBER, { budgetMs: 5000 });
    await expect(new Kylm360Tracker({ fetcher: vi.fn<typeof fetch>().mockResolvedValue(response(text('not-found'))) })
      .fetch(UNKNOWN, { budgetMs: 5000 })).rejects.toMatchObject({ kind: 'not_found' });
    await expect(lookup(text('departed'), { status: 404 })).rejects.toMatchObject({ kind: 'transport' });
    await expect(lookup('', { status: 302, headers: { Location: 'https://www.kylm360.com/' } })).rejects.toMatchObject({ kind: 'transport' });
    await expect(lookup('<html><title>Just a moment...</title></html>')).rejects.toMatchObject({ kind: 'challenge' });
    await expect(lookup('<html>maintenance</html>')).rejects.toMatchObject({ kind: 'schema' });
    await expect(lookup('', { status: 429, headers: { 'retry-after': '7' } })).rejects.toMatchObject({ kind: 'rate_limited' });
  });

  it('accepts a number shape only, without a request', async () => {
    expect(normalizeKylm360Number(` ${NUMBER} `)).toBe(NUMBER);
    for (const number of ['12345', 'ABCDEFGHIJ', '1'.repeat(31), '800888/09999', '']) {
      expect(() => normalizeKylm360Number(number)).toThrow(expect.objectContaining({ kind: 'invalid_input' }));
    }
    const fetcher = vi.fn<typeof fetch>();
    await expect(new Kylm360Tracker({ fetcher }).fetch('12345')).rejects.toMatchObject({ kind: 'invalid_input' });
    expect(fetcher).not.toHaveBeenCalled();
    const controller = new AbortController();
    controller.abort();
    await expect(new Kylm360Tracker({ fetcher }).fetch(NUMBER, { signal: controller.signal })).rejects.toThrow();
    expect(fetcher).not.toHaveBeenCalled();
    expect(adapter({ fetcher, recorder: NOOP_RECORDER } as never)).toMatchObject({ id: 'kylm360', steps: ['direct', 'retry'], recordsSteps: true });
  });

  it('maps the sentences seen', () => {
    expect(statusMap.stage(null, '上海网点已经开动')).toBe('in_transit');
    expect(statusMap.stage(null, '上海网点发往昆山分拨中心')).toBe('in_transit');
    expect(statusMap.stage('1', '上海网点已经开动')).toBeUndefined();
  });
});
