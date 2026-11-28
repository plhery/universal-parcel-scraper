import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { normalizeStatusWording } from '../../core/status/statusMap.js';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { adapter, normalizeYiluyzNumber, parseYiluyz, YiluyzTracker, yiluyzLookupUrl } from './adapter.js';
import { statusMap, yiluyzStage } from './status.js';
import numbers from './numbers.json' with { type: 'json' };
import statuses from './statuses.json' with { type: 'json' };

const SAMPLE = numbers.records[0]!.number;
const UNKNOWN = 'YLA9999ZZ';
const page = (name: string) => readFileSync(new URL(`./fixtures/${name}.html`, import.meta.url), 'utf8');
const shell = (rows: string) => `<!DOCTYPE html><html><head><meta charset="utf-8" /><title>一路运转</title></head><body>
  <table class="yundanTable">${rows}</table></body></html>`;
const heading = (text: string) => `<tr><th colspan="2">${text}</th></tr><tr><th>处理时间</th><th>运单状态</th></tr>`;
const row = (clock: string, text: string) => `<tr><td style="width: 300px;">${clock}</td><td>${text}  </td></tr>`;
const response = (body: string, init: ResponseInit = {}) => new Response(body,
  { status: 200, headers: { 'content-type': 'text/html; charset=utf-8' }, ...init });

describe('Yilu Yunzhuan tracking lookup', () => {
  it('asks the select page for the whole number through the supplied transport', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(response(page('handed-to-sf')));
    const recorder = { ...NOOP_RECORDER, step: vi.fn(), lookup: vi.fn() };
    const result = await new YiluyzTracker({ fetcher, recorder, userAgent: 'SyntheticHost/1.0' }).fetch(` ${SAMPLE.toLowerCase()} `, { budgetMs: 5000 });
    expect(result.events).toHaveLength(7);
    expect(fetcher).toHaveBeenCalledOnce();
    const [url, init] = fetcher.mock.calls[0]!;
    expect(String(url)).toBe(`https://www.16zcn.com/select/?num=${SAMPLE}`);
    expect(yiluyzLookupUrl(SAMPLE)).toBe(`https://www.16zcn.com/select/?num=${SAMPLE}`);
    expect(init).toMatchObject({ redirect: 'manual', signal: expect.any(AbortSignal), headers: { 'User-Agent': 'SyntheticHost/1.0' } });
    expect(recorder.step).toHaveBeenCalledWith(expect.objectContaining({ carrier: 'yiluyz', step: 'direct', outcome: 'ok' }));
  });

  it('reads the rows on their wall clock, newest first, and the SF Express waybill it was handed to', () => {
    const result = parseYiluyz(page('handed-to-sf'), SAMPLE);
    expect(result).toMatchObject({ status: 'in_transit', current_stage: 'in_transit', current_stage_source: 'carrier_map',
      last_update: null, last_update_local: '2026-05-13T06:34:48', expected_delivery: null,
      delivery_carrier: 'sf-express', delivery_tracking_number: 'SF5131880122887' });
    expect(result.events!.map((event) => [event.local_time, event.description, event.stage])).toEqual([
      ['2026-05-13T06:34:48', '清关完毕，交付给国内快递派送中(如果查不到物流就是海关查验中,请继续等待)', 'in_transit'],
      ['2026-05-12T07:32:40', '清关中', 'customs'],
      ['2026-05-08T06:33:52', '到达中国清关口岸，准备进入清关程序', 'customs'],
      ['2026-05-02T15:52:15', '到达落地口岸，等待转运至清关口岸', 'in_transit'],
      ['2026-05-01T13:52:45', '货物已从美国发往中国', 'in_transit'],
      ['2026-05-01T13:22:45', '包裹已揽收，等待扫描出库之后送往机场.为了配合海关清关，请客户在网站首页上传身份证正反面', 'accepted'],
      ['2026-04-29T21:44:50', '运单创建成功', 'registered'],
    ]);
    expect(result.events!.every((event) => event.time === undefined && event.stage_source === 'carrier_map')).toBe(true);
    // The hand-over line and the hidden notice are not rows.
    expect(JSON.stringify(result)).not.toMatch(/阿里云|温馨提示/u);
  });

  it('reads the tracker\'s answer for a waybill it does not know as not found', async () => {
    expect(() => parseYiluyz(page('not-found'), UNKNOWN)).toThrow(expect.objectContaining({ kind: 'not_found' }));
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(response(page('not-found')));
    await expect(new YiluyzTracker({ fetcher }).fetch(UNKNOWN, { budgetMs: 5000 })).rejects.toMatchObject({ kind: 'not_found' });
    expect(fetcher).toHaveBeenCalledOnce();
  });

  it('refuses a page for another number, a changed page and an impossible clock', () => {
    const rows = row('2026/4/29 21:44:50', '运单创建成功');
    expect(() => parseYiluyz(shell(`${heading('运单编号：YLA1111AA')}${rows}`), SAMPLE)).toThrow(expect.objectContaining({ kind: 'schema' }));
    expect(() => parseYiluyz('<html><body><p>维护中</p></body></html>', SAMPLE)).toThrow(expect.objectContaining({ kind: 'schema' }));
    expect(() => parseYiluyz(shell(`${heading(`运单编号：${SAMPLE}`)}${row('2026/2/30 08:00:00', '清关中')}`), SAMPLE))
      .toThrow(expect.objectContaining({ kind: 'schema' }));
    expect(() => parseYiluyz(shell(heading(`运单编号：${SAMPLE}`)), SAMPLE))
      .toThrow(expect.objectContaining({ name: 'NoHistoryError', reason: 'listed' }));
  });

  it('names no courier when the heading names one whose rules do not offer the waybill', () => {
    const rows = row('2026/5/13 6:34:48', '清关完毕，交付给国内快递派送中');
    const handedTo = (text: string) => parseYiluyz(shell(`${heading(`运单编号：${SAMPLE}&nbsp;&nbsp;转运至：${text}`)}${rows}`), SAMPLE);
    expect(handedTo('顺丰快递GO（SF5131880122887）')).toMatchObject({ delivery_carrier: 'sf-express' });
    expect(handedTo('顺丰快递GO（123）')).not.toHaveProperty('delivery_carrier');
    expect(handedTo('某某快递（SF5131880122887）')).not.toHaveProperty('delivery_tracking_number');
  });

  it('reads a browser check as a challenge, a missing page as a transport failure and a server error as indeterminate', async () => {
    const check = '<html><head><title>Just a moment...</title></head><body><script>window._cf_chl_opt={}</script></body></html>';
    expect(() => parseYiluyz(check, SAMPLE)).toThrow(expect.objectContaining({ kind: 'challenge' }));
    const challenged = vi.fn<typeof fetch>().mockResolvedValue(response(check, { status: 403 }));
    await expect(new YiluyzTracker({ fetcher: challenged }).fetch(SAMPLE, { budgetMs: 5000 })).rejects.toMatchObject({ kind: 'challenge' });
    const moved = vi.fn<typeof fetch>().mockResolvedValue(response('', { status: 404 }));
    await expect(new YiluyzTracker({ fetcher: moved }).fetch(SAMPLE, { budgetMs: 5000 })).rejects.toMatchObject({ kind: 'transport', status: 404 });
    const refused = vi.fn<typeof fetch>().mockResolvedValue(response('Server Error', { status: 500 }));
    await expect(new YiluyzTracker({ fetcher: refused }).fetch(SAMPLE, { budgetMs: 5000 })).rejects.toMatchObject({ kind: 'indeterminate' });
  });

  it('rejects malformed input before any request', async () => {
    const fetcher = vi.fn<typeof fetch>();
    const tracker = adapter({ fetcher, recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });
    await expect(tracker.track({ number: 'YLA' })).rejects.toMatchObject({ kind: 'invalid_input' });
    await expect(tracker.track({ number: 'YLA9261AN<script>' })).rejects.toMatchObject({ kind: 'invalid_input' });
    expect(normalizeYiluyzNumber(' yla-9261 an ')).toBe(SAMPLE);
    expect(fetcher).not.toHaveBeenCalled();
  });

  it('maps every recorded wording to its stage', () => {
    for (const entry of statuses.entries) {
      expect(statusMap.stage('', normalizeStatusWording(entry.wording))).toBe(entry.stage);
      expect(yiluyzStage(entry.wording)).toEqual({ stage: entry.stage, source: 'carrier_map' });
    }
  });
});
