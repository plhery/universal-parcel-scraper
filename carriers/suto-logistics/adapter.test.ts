import { readFileSync } from 'node:fs';
import { Agent } from 'undici';
import { describe, expect, it, vi } from 'vitest';
import { carrierIdFromName } from '../../core/catalog/hints.js';
import { detectCarrierMatch } from '../../core/detection/index.js';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { fetchTrusting } from '../../core/transport/https.js';
import { createTracker } from '../../facade/index.js';
import { viewerText } from '../../testing/viewerText.js';
import { SECTIGO_DV_R36 } from '../homexpress/certificate.js';
import { adapter, normalizeSutoNumber, parseSutoPage, SUTO_PAGE, sutoLookup, sutoStage, SutoTracker, sutoWording } from './adapter.js';

const trusting = vi.hoisted(() => vi.fn<typeof fetch>());
vi.mock('../../core/transport/https.js', () => ({ fetchTrusting: vi.fn(() => trusting) }));

const fixture = (name: string) => readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8');
const delivered = fixture('delivered.html');
const missing = fixture('not-found.html');
const NUMBER = '8000050249515';
const UNKNOWN = '1234567890123';
const html = (body: string, status = 200) => () => new Response(body, { status, headers: { 'Content-Type': 'text/html; charset=UTF-8' } });
const environment = (fetcher: typeof fetch) => ({ fetcher, recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });
const page = (rows: readonly (readonly [string, string])[], number = NUMBER, after = '') => `<section><form method="GET" class="fBox">
<input class="fTxt" type="text" name="no" value="${number}" placeholder="" /><button class="fBtn">我要查询</button></form>
<div class="txtbox">${rows.map(([time, text]) => `<ul>\n<li>${time}</li>\n<li>${text}</li>\n</ul>`).join('\n')}</div>${after}</section>`;

describe('Suto Logistics pages', () => {
  it("reads the public sample's rows newest first on their wall clocks, a signature by picture naming nobody", () => {
    const result = parseSutoPage(delivered, NUMBER);
    expect(result.events!.map(({ local_time, description, provider_code, location, stage, stage_source }) =>
      [local_time, description, provider_code ?? null, location ?? null, stage ?? null, stage_source ?? null])).toEqual([
      ['2026-12-08T13:00:59', '快件已签收，签收站点【绍兴孙端分部】', '已签收', '绍兴孙端分部', 'delivered', 'wording:language'],
      ['2026-12-08T10:56:56', '派件中【绍兴孙端分部】', '派件中', '绍兴孙端分部', 'out_for_delivery', 'carrier_map'],
      ['2026-12-08T10:56:46', '到达【绍兴孙端分部】', '到达', '绍兴孙端分部', 'in_transit', 'carrier_map'],
      ['2026-12-08T10:54:00', '到达【绍兴】', '到达', '绍兴', 'in_transit', 'carrier_map'],
      ['2026-12-08T08:07:07', '离开【杭州分拨中心】发往【绍兴】', '离开', '杭州分拨中心', 'in_transit', 'carrier_map'],
      ['2026-12-08T04:15:06', '到达【杭州分拨中心】', '到达', '杭州分拨中心', 'in_transit', 'carrier_map'],
      ['2026-12-07T20:43:17', '离开【南通分拨中心】发往【杭州分拨中心】', '离开', '南通分拨中心', 'in_transit', 'carrier_map'],
      ['2026-12-07T20:42:23', '到达【南通分拨中心】', '到达', '南通分拨中心', 'in_transit', 'carrier_map'],
      ['2026-12-07T17:07:18', '【海门二部】,已揽收', '已揽收', '海门二部', 'accepted', 'carrier_map'],
    ]);
    expect(result).toEqual({ status: 'delivered', current_stage: 'delivered', current_stage_source: 'wording:language', provider_code: '已签收',
      last_status_text: '快件已签收，签收站点【绍兴孙端分部】', last_update: null, last_update_local: '2026-12-08T13:00:59',
      expected_delivery: null, events: result.events });
    expect(JSON.stringify(result)).not.toContain('图片签收');
  });

  it('reads who signed and the courier of the round, and neither once the parcel went back', () => {
    const rows: [string, string][] = [['2026-11-03 10:00:00', '快件已签收，签收人【示例甲】，签收站点【示例分部】'],
      ['2026-11-03 09:00:00', '派件中【示例分部】，派件员【示例乙 13800000000】']];
    const result = parseSutoPage(page(rows), NUMBER);
    expect(result).toMatchObject({ current_stage: 'delivered', signed_by: '示例甲', courier_name: '示例乙', courier_phone: '13800000000' });
    expect(viewerText(result)).not.toMatch(/示例甲|示例乙|1380000/);
    const none = parseSutoPage(page([['2026-11-03 10:00:00', '快件已签收，签收人【】，签收站点【示例分部】'], ['2026-11-03 09:00:00', '派件中【示例分部】']]), NUMBER);
    expect(none).not.toHaveProperty('signed_by');
    expect(none).not.toHaveProperty('courier_name');
  });

  it("takes out signatories, couriers and phones, keeps a return as one, and orders rows by their clocks", () => {
    expect(sutoWording('快件已签收，签收人【示例】，签收站点【示例分部】')).toBe('快件已签收，签收站点【示例分部】');
    expect(sutoWording('派件中【示例分部】，派件员【示例 13800000000】')).toBe('派件中【示例分部】');
    expect(sutoWording('到达【示例分部】，联系电话：0510-88888888')).toBe('到达【示例分部】');
    const result = parseSutoPage(page([
      ['2026-11-02 09:00:00', '派件中【示例分部】'],
      ['2026-11-03 10:00:00', '快件已签收，签收人【示例】，退回寄件人'],
      ['2026-11-02 09:00:00', '派件中【示例分部】'],
      ['2026-11-01 08:00:00', '签收人【示例】'],
      ['2026-11-01 07:00:00', '示例通知'],
    ]), NUMBER);
    expect(result.events!.map(({ local_time, description, stage }) => [local_time, description, stage ?? null])).toEqual([
      ['2026-11-03T10:00:00', '快件已签收，退回寄件人', 'returned'],
      ['2026-11-02T09:00:00', '派件中【示例分部】', 'out_for_delivery'],
      ['2026-11-01T07:00:00', '示例通知', null],
    ]);
    expect(JSON.stringify(result)).not.toMatch(/示例】|1380000/);
    expect(result).toMatchObject({ status: 'exception', current_stage: 'returned', last_update_local: '2026-11-03T10:00:00' });
    expect(sutoStage(undefined, '示例通知')).toBeNull();
  });

  it('reads the not-found notice as not found, another echoed number as inconclusive and other pages as such', () => {
    expect(() => parseSutoPage(missing, UNKNOWN)).toThrow(expect.objectContaining({ kind: 'not_found' }));
    expect(() => parseSutoPage(delivered, '8000050249516')).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    expect(() => parseSutoPage(page([], NUMBER, '未查到信息').replace(/name="no" value="[^"]*"/, 'name="no"'), NUMBER))
      .toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    expect(() => parseSutoPage('<html><title>Just a moment...</title></html>', NUMBER)).toThrow(expect.objectContaining({ kind: 'challenge' }));
    for (const body of ['<html></html>', page([]), page([['soon', '到达【示例】']]), page([['2026-02-30 10:00:00', '到达【示例】']]),
      page([['2026-11-01 08:00:00', '签收人【示例】']]), page(Array.from({ length: 301 }, () => ['2026-11-01 08:00:00', '到达【示例】'] as const))]) {
      expect(() => parseSutoPage(body, NUMBER), body.slice(-120)).toThrow(expect.objectContaining({ kind: 'schema' }));
    }
  });

  it('takes 6 to 30 letters and digits without spaces or hyphens', () => {
    expect(normalizeSutoNumber(' 8000-0502 49515 ')).toBe(NUMBER);
    expect(normalizeSutoNumber('80000489836470007')).toBe('80000489836470007');
    for (const other of ['80000', 'ABCDEFGH', '1'.repeat(31), `${NUMBER},${NUMBER}`]) {
      expect(() => normalizeSutoNumber(other), other).toThrow(expect.objectContaining({ kind: 'invalid_input' }));
    }
  });

  it('takes the firm’s names and claims no shape', () => {
    expect(carrierIdFromName('速通物流')).toBe('suto-logistics');
    expect(detectCarrierMatch(NUMBER).candidates ?? []).not.toContain('suto-logistics');
  });
});

describe('Suto Logistics tracker', () => {
  const tracker = (answer: () => Response) => {
    const fetcher = vi.fn<typeof fetch>(async (url, init) => {
      expect([String(url), init?.method, new Headers(init?.headers).get('referer')]).toEqual([sutoLookup(NUMBER), 'GET', SUTO_PAGE]);
      return answer();
    });
    return { fetcher, tracker: new SutoTracker({ fetcher, recorder: NOOP_RECORDER }) };
  };

  it('asks the query page for the waybill and reads its answers', async () => {
    expect(sutoLookup(NUMBER)).toBe(`https://www.sut56.com/service-query?no=${NUMBER}`);
    await expect(tracker(html(delivered)).tracker.fetch(NUMBER)).resolves.toMatchObject({ status: 'delivered' });
    await expect(tracker(html(missing.replaceAll(UNKNOWN, NUMBER))).tracker.fetch(NUMBER)).rejects.toMatchObject({ kind: 'not_found' });
    const { fetcher } = tracker(html(delivered));
    await expect(adapter(environment(fetcher)).track({ number: NUMBER })).resolves.toMatchObject({ status: 'delivered' });
  });

  it('reads refusals, limits, bot checks and other statuses as such', async () => {
    await expect(tracker(html('', 429)).tracker.fetch(NUMBER)).rejects.toMatchObject({ kind: 'rate_limited' });
    await expect(tracker(html('', 403)).tracker.fetch(NUMBER)).rejects.toMatchObject({ kind: 'challenge' });
    await expect(tracker(html('<title>Just a moment...</title>')).tracker.fetch(NUMBER)).rejects.toMatchObject({ kind: 'challenge' });
    await expect(tracker(html('', 404)).tracker.fetch(NUMBER, { budgetMs: 2_000 })).rejects.toMatchObject({ kind: 'transport' });
  });

  it('reads the site over the global fetch trusting the intermediate it leaves out, and through a host’s own fetcher with a dispatcher that trusts it', async () => {
    trusting.mockImplementation(async () => html(delivered)());
    await expect(new SutoTracker().fetch(NUMBER)).resolves.toMatchObject({ status: 'delivered' });
    await expect(createTracker({ providers: [], env: {} }).track({ number: NUMBER, carrier: 'suto-logistics' }))
      .resolves.toMatchObject({ source: 'suto-logistics' });
    expect(trusting).toHaveBeenCalledTimes(2);
    expect(fetchTrusting).toHaveBeenCalledWith([SECTIGO_DV_R36]);
    const own = vi.fn<typeof fetch>().mockImplementation(async () => html(delivered)());
    await expect(createTracker({ fetcher: own, providers: [], env: {} }).track({ number: NUMBER, carrier: 'suto-logistics' }))
      .resolves.toMatchObject({ source: 'suto-logistics' });
    expect(own).toHaveBeenCalledTimes(1);
    expect((own.mock.calls[0]![1] as { dispatcher?: unknown }).dispatcher).toBeInstanceOf(Agent);
  });

  it('asks nothing for a number the page would not search', async () => {
    const { fetcher, tracker: suto } = tracker(html(delivered));
    await expect(suto.fetch('80000')).rejects.toMatchObject({ kind: 'invalid_input' });
    expect(fetcher).not.toHaveBeenCalled();
  });
});
