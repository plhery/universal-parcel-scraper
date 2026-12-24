import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { carrierIdFromName } from '../../core/catalog/hints.js';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { viewerText } from '../../testing/viewerText.js';
import { adapter, CanadaAirTracker, canadaAirLookup, canadaAirStage, canadaAirWording, normalizeCanadaAirNumber,
  parseCanadaAirPage } from './adapter.js';

const fixture = (name: string) => readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8');
const cleared = fixture('printed-to-customs.html');
const missing = fixture('not-found.html');
const NUMBER = 'G02955058141';
const html = (body: string, status = 200) => () => new Response(body, { status, headers: { 'Content-Type': 'text/html; charset=utf-8' } });
const environment = (fetcher: typeof fetch) => ({ fetcher, recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });
const page = (rows: readonly (readonly [string, string, string])[], number = NUMBER) => `<div class="fixed">
<span class="fl ordercodetype"><i style="color:#44b549">派</i>${number}</span></div>
<div class="demo cn"><div class="history"><div class="history-date"><ul><h2 class="first"><a class="more-history" href="#">${number}</a></h2>
${rows.map(([day, clock, text]) => `<li class=" "><h3>${day}<span > ${clock}</span></h3><dl class=" bg_1"><dt>${text}</dt></dl></li>`).join('\n')}
</ul></div></div></div><div class="demo en"></div>`;

describe('Canada Air Express pages', () => {
  it("reads the public sample's Chinese rows newest first, without the customer's nickname", () => {
    const result = parseCanadaAirPage(cleared, NUMBER);
    expect(result.events!.map(({ local_time, description, provider_code, location, stage, stage_source }) =>
      [local_time, description, provider_code ?? null, location ?? null, stage ?? null, stage_source ?? null])).toEqual([
      ['2026-03-27T11:29:27', '【中国海关快件监管中心】清关完毕，包裹已放行，转交快递转运中心', '清关完毕', '中国海关快件监管中心', 'in_transit', 'wording:language'],
      ['2026-03-21T07:26:00', '快件到达【一级转运中心】', '快件到达', '一级转运中心', 'in_transit', 'wording:language'],
      ['2026-03-19T22:44:13', '快件已发往下一站，准备接收【一级转运中心】', '发往下一站', '一级转运中心', 'in_transit', 'carrier_map'],
      ['2026-03-15T09:28:36', '【民航快递Edmonton旗舰店】单号已打印', '单号已打印', '民航快递Edmonton旗舰店', 'registered', 'carrier_map'],
    ]);
    expect(result).toEqual({ status: 'in_transit', current_stage: 'in_transit', current_stage_source: 'wording:language', provider_code: '清关完毕',
      last_status_text: '【中国海关快件监管中心】清关完毕，包裹已放行，转交快递转运中心', last_update: null,
      last_update_local: '2026-03-27T11:29:27', expected_delivery: null, dimensions_text: '30.1 × 28.5 × 3.7 cm', events: result.events });
    expect(JSON.stringify(result)).not.toContain('示例昵称');
  });

  it('takes out nicknames, couriers and phones, and orders rows on one clock as they came', () => {
    expect(canadaAirWording('【民航快递示例店-示例】单号已打印')).toBe('【民航快递示例店】单号已打印');
    expect(canadaAirWording('快件派送中，快递员【示例】，电话13800000000')).toBe('快件派送中');
    expect(canadaAirWording('已签收，签收人：示例')).toBe('已签收');
    const result = parseCanadaAirPage(page([
      ['2026-03-15', '09:28:36', '【示例店-示例】单号已打印'],
      ['2026-03-15', '09:28:36', '示例通知'],
      ['2026-03-16', '10:00:00', '快递员示例 13800000000'],
    ]), NUMBER);
    expect(result.events!.map(({ local_time, description }) => [local_time, description])).toEqual([
      ['2026-03-15T09:28:36', '示例通知'], ['2026-03-15T09:28:36', '【示例店】单号已打印'],
    ]);
    expect(result).toMatchObject({ status: 'pending', current_stage: 'registered', last_status_text: '示例通知' });
    expect(JSON.stringify(result)).not.toMatch(/店-示例|1380000/);
    expect(canadaAirStage(undefined, '示例通知')).toBeNull();
  });

  it('gives the courier, their phone and who signed in their own fields', () => {
    const result = parseCanadaAirPage(page([
      ['2026-03-28', '09:00:00', '快件派送中，快递员：示例名，电话13800000000'],
      ['2026-03-28', '12:00:00', '已签收，签收人：示例收'],
    ]), NUMBER);
    expect(result).toMatchObject({ status: 'delivered', courier_name: '示例名', courier_phone: '13800000000', signed_by: '示例收' });
    expect(viewerText(result)).not.toMatch(/示例|13800000000/);
  });

  it('takes a pre-order number the page lists, and reads another number as inconclusive', () => {
    expect(parseCanadaAirPage(cleared, '20260314119')).toMatchObject({ provider_code: '清关完毕' });
    expect(() => parseCanadaAirPage(cleared, 'G02955058142')).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
  });

  it('reads the not-found alert as not found, a bot check as such and other pages as schema errors', () => {
    expect(() => parseCanadaAirPage(missing, 'QX0000000000')).toThrow(expect.objectContaining({ kind: 'not_found' }));
    expect(() => parseCanadaAirPage('<html><title>Just a moment...</title></html>', NUMBER)).toThrow(expect.objectContaining({ kind: 'challenge' }));
    for (const body of ['<html></html>', page([]), page([['2026-02-30', '10:00:00', '快件到达【示例】']]), page([['2026-03-15', '10:00:00', '电话13800000000']]),
      page(Array.from({ length: 301 }, () => ['2026-03-15', '10:00:00', '快件到达【示例】'] as const))]) {
      expect(() => parseCanadaAirPage(body, NUMBER), body.slice(-120)).toThrow(expect.objectContaining({ kind: 'schema' }));
    }
  });

  it('takes 6 to 30 letters and digits without spaces or hyphens', () => {
    expect(normalizeCanadaAirNumber(' g0295-5058 141 ')).toBe(NUMBER);
    for (const other of ['G0295', 'ABCDEFGH', '1'.repeat(31)]) {
      expect(() => normalizeCanadaAirNumber(other), other).toThrow(expect.objectContaining({ kind: 'invalid_input' }));
    }
  });

  it('takes the firm’s names', () => {
    expect(carrierIdFromName('加拿大民航快递')).toBe('canada-air-express');
  });
});

describe('Canada Air Express tracker', () => {
  const tracker = (answer: () => Response) => {
    const fetcher = vi.fn<typeof fetch>(async (url, init) => {
      expect([String(url), init?.method]).toEqual([canadaAirLookup(NUMBER), 'GET']);
      return answer();
    });
    return { fetcher, tracker: new CanadaAirTracker({ fetcher, recorder: NOOP_RECORDER }) };
  };

  it('asks the waybill page for the number and reads its answers', async () => {
    expect(canadaAirLookup(NUMBER)).toBe(`https://main.air-gtc.cn/WaybillInfo.aspx?KeyWord=${NUMBER}`);
    await expect(tracker(html(cleared)).tracker.fetch(NUMBER)).resolves.toMatchObject({ status: 'in_transit' });
    await expect(tracker(html(missing)).tracker.fetch(NUMBER)).rejects.toMatchObject({ kind: 'not_found' });
    const { fetcher } = tracker(html(cleared));
    await expect(adapter(environment(fetcher)).track({ number: NUMBER })).resolves.toMatchObject({ status: 'in_transit' });
  });

  it('reads refusals, limits and other statuses as such', async () => {
    await expect(tracker(html('', 429)).tracker.fetch(NUMBER)).rejects.toMatchObject({ kind: 'rate_limited' });
    await expect(tracker(html('', 403)).tracker.fetch(NUMBER)).rejects.toMatchObject({ kind: 'challenge' });
    await expect(tracker(html('', 302)).tracker.fetch(NUMBER, { budgetMs: 2_000 })).rejects.toMatchObject({ kind: 'transport' });
  });

  it('asks nothing for a number the page would not search', async () => {
    const { fetcher, tracker: air } = tracker(html(cleared));
    await expect(air.fetch('G0295')).rejects.toMatchObject({ kind: 'invalid_input' });
    expect(fetcher).not.toHaveBeenCalled();
  });
});
