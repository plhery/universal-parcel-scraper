import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { detectCarrierMatch } from '../../core/detection/index.js';
import { normalizeStatusWording } from '../../core/status/statusMap.js';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { adapter, homeCourierUrl, HomeCourierTracker } from './adapter.js';
import { normalizeHomeCourierNumber, parseHomeCourier } from './parser.js';
import { homeCourierStage, statusMap } from './status.js';
import numbers from './numbers.json' with { type: 'json' };
import statuses from './statuses.json' with { type: 'json' };

const NUMBER = numbers.records[0]!.number;
const UNKNOWN = `${NUMBER.slice(0, -1)}9`;
type Name = 'deleted' | 'not-found';
const page = (name: Name) => readFileSync(new URL(`./fixtures/${name}.html`, import.meta.url), 'utf8');
const response = (body: string, init: ResponseInit = {}) => new Response(body,
  { status: 200, headers: { 'content-type': 'text/html; charset=UTF-8' }, ...init });
const table = (rows: string, number = NUMBER) => `<input type="text" id="tnum" name="tnum" class="form-control" value="${number}" required />
  <table class="table table-bordered">${rows}</table>`;

describe('Home Courier tracking lookup', () => {
  it('reads the waybill\'s page from its address through the supplied transport', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(response(page('deleted')));
    const recorder = { ...NOOP_RECORDER, step: vi.fn(), lookup: vi.fn() };
    const result = await new HomeCourierTracker({ fetcher, recorder, userAgent: 'SyntheticHost/1.0' })
      .fetch(` ${NUMBER.slice(0, 4)}-${NUMBER.slice(4)} `, { budgetMs: 5000 });
    expect(result.events).toHaveLength(4);
    expect(fetcher).toHaveBeenCalledOnce();
    const [url, init] = fetcher.mock.calls[0]!;
    expect(String(url)).toBe(`https://homecourier.ca/tracking/?tnum=${NUMBER}`);
    expect(String(url)).toBe(homeCourierUrl(NUMBER));
    expect(init).toMatchObject({ method: 'GET', redirect: 'manual', signal: expect.any(AbortSignal), headers: { 'User-Agent': 'SyntheticHost/1.0' } });
    expect(recorder.step).toHaveBeenCalledWith(expect.objectContaining({ carrier: 'homecourier', step: 'direct', outcome: 'ok' }));
  });

  it('reads the sample newest first on its wall clock, with China as the destination and no city', () => {
    const result = parseHomeCourier(page('deleted'), NUMBER);
    expect(result).toEqual({ status: 'exception', current_stage: 'exception', current_stage_source: 'carrier_map',
      last_status_text: '单号已删除', last_update: null, last_update_local: '2026-05-06T21:59:06', expected_delivery: null,
      destination_country: 'CN', events: [
        { local_time: '2026-05-06T21:59:06', description: '单号已删除', stage: 'exception', stage_source: 'carrier_map' },
        { local_time: '2026-04-10T14:45:29', description: '包裹入库', stage: 'accepted', stage_source: 'carrier_map' },
        { local_time: '2026-04-09T20:15:36', description: '包裹揽收', stage: 'accepted', stage_source: 'carrier_map' },
        { local_time: '2026-04-09T06:28:58', description: '创建运单', stage: 'registered', stage_source: 'carrier_map' },
      ] });
    expect(JSON.stringify(result)).not.toContain('成都');
  });

  it('keeps the later row first on equal clocks, and no country for a destination outside China\'s names', () => {
    const result = parseHomeCourier(table(`<tr class="success"><td>目的地</td><td>Vancouver</td></tr>
      <tr><td>2026-04-09 06:28:58</td><td>创建运单</td></tr><tr><td>2026-04-09 06:28:58</td><td>包裹揽收</td></tr>`), NUMBER);
    expect(result.events!.map((event) => event.description)).toEqual(['包裹揽收', '创建运单']);
    expect(result).not.toHaveProperty('destination_country');
  });

  it('reads the page\'s unknown-waybill answer as not found and anything else as a failure, never as not found', async () => {
    expect(() => parseHomeCourier(page('not-found'), UNKNOWN)).toThrow(expect.objectContaining({ kind: 'not_found' }));
    expect(() => parseHomeCourier(page('not-found'), NUMBER)).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    expect(() => parseHomeCourier(page('deleted'), UNKNOWN)).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    expect(() => parseHomeCourier('<html><title>单号查询 - 如家国际快递</title></html>', NUMBER)).toThrow(expect.objectContaining({ kind: 'schema' }));
    expect(() => parseHomeCourier(table(''), NUMBER)).toThrow(expect.objectContaining({ name: 'NoHistoryError' }));
    expect(() => parseHomeCourier(table('<tr class="success"><td>目的地</td><td>四川省成都市</td></tr>'), NUMBER)).toThrow(expect.objectContaining({ name: 'NoHistoryError' }));
    expect(() => parseHomeCourier(table('<tr><td>2026-04-09 06:28</td><td>创建运单</td></tr>'), NUMBER)).toThrow(expect.objectContaining({ kind: 'schema' }));
    expect(() => parseHomeCourier(table('<tr><td>2026-02-30 06:28:58</td><td>创建运单</td></tr>'), NUMBER)).toThrow(expect.objectContaining({ kind: 'schema' }));
    expect(() => parseHomeCourier(table('<tr><td>2026-04-09 06:28:58</td><td>创建运单</td><td>x</td></tr>'), NUMBER)).toThrow(expect.objectContaining({ kind: 'schema' }));
    const lookup = (body: string, init?: ResponseInit) => new HomeCourierTracker({ fetcher: vi.fn<typeof fetch>().mockResolvedValue(response(body, init)) })
      .fetch(UNKNOWN, { budgetMs: 5000 });
    await expect(lookup(page('not-found'))).rejects.toMatchObject({ kind: 'not_found' });
    await expect(lookup(page('not-found'), { status: 404 })).rejects.toMatchObject({ kind: 'transport' });
    await expect(lookup('', { status: 301, headers: { Location: 'https://homecourier.ca/' } })).rejects.toMatchObject({ kind: 'transport' });
    await expect(lookup('<html><title>Just a moment...</title></html>', { status: 403 })).rejects.toMatchObject({ kind: 'challenge' });
    await expect(lookup('<html><title>Just a moment...</title><script>_cf_chl_opt={}</script></html>')).rejects.toMatchObject({ kind: 'challenge' });
    await expect(lookup('', { status: 429, headers: { 'retry-after': '7' } })).rejects.toMatchObject({ kind: 'rate_limited' });
  });

  it('accepts letters and digits only, one number, without a request', async () => {
    expect(normalizeHomeCourierNumber(` ${NUMBER} `)).toBe(NUMBER);
    for (const number of ['13053', 'HOMECOURIER', '1'.repeat(31), `${NUMBER},${UNKNOWN}`, '']) {
      expect(() => normalizeHomeCourierNumber(number)).toThrow(expect.objectContaining({ kind: 'invalid_input' }));
    }
    const fetcher = vi.fn<typeof fetch>();
    await expect(new HomeCourierTracker({ fetcher }).fetch(`${NUMBER}&x=1`)).rejects.toMatchObject({ kind: 'invalid_input' });
    const controller = new AbortController();
    controller.abort();
    await expect(new HomeCourierTracker({ fetcher }).fetch(NUMBER, { signal: controller.signal })).rejects.toThrow();
    expect(fetcher).not.toHaveBeenCalled();
    expect(adapter({ fetcher, recorder: NOOP_RECORDER } as never)).toMatchObject({ id: 'homecourier', steps: ['direct', 'retry'], recordsSteps: true });
  });

  it('offers Home Courier for no number shape', () => {
    for (const record of numbers.records) expect(detectCarrierMatch(record.number).candidates).not.toContain('homecourier');
  });

  it('maps each status in statuses.json, else by the shared wording rules', () => {
    for (const entry of statuses.entries) expect(statusMap.stage(null, normalizeStatusWording(entry.wording)), entry.wording).toBe(entry.stage);
    expect(statusMap.stage(null, '新的状态')).toBeUndefined();
    expect(homeCourierStage('已签收')).toMatchObject({ stage: 'delivered' });
    expect(homeCourierStage('新的状态')).toBeNull();
  });
});
