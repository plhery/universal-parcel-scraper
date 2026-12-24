import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { detectCarrierMatch } from '../../core/detection/index.js';
import { createTracker } from '../../facade/index.js';
import { viewerText } from '../../testing/viewerText.js';
import { ShengfengTracker } from './adapter.js';
import { normalizeShengfengNumber, parseShengfeng, SHENGFENG_PAGE, shengfengJson, shengfengLookupUrl, shengfengWording } from './parser.js';
import { statusMap } from './status.js';

const DELIVERED = '51194307';
const raw = (name: string) => readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8');
type Trace = Record<string, unknown>;
type Waybill = Record<string, unknown> & { traces: Trace[] };
type Reply = { data: string | null; msg: string | null; state: boolean };
const fixture = (name: string) => JSON.parse(raw(name)) as Reply;
const waybills = (edit: (list: Waybill[]) => void): Reply => {
  const reply = fixture('delivered.json');
  const list = JSON.parse(reply.data!) as Waybill[];
  edit(list);
  return { ...reply, data: JSON.stringify(list) };
};
const response = (body: string, status = 200) => new Response(body, { status, headers: { 'Content-Type': 'text/html; charset=utf-8' } });

describe('Shengfeng Logistics guest adapter', () => {
  it('asks the order search\'s lookup with the waybill encoded twice and no phone', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(response(raw('delivered.json')));
    const result = await new ShengfengTracker({ fetcher, userAgent: 'SyntheticHost/1' }).fetch(' 5119 4307 ', { budgetMs: 5000 });
    expect(fetcher).toHaveBeenCalledOnce();
    const [url, init] = fetcher.mock.calls[0]!;
    expect(String(url)).toMatch(/^https:\/\/w3o-csp\.sfwl\.net\/Search\/GetTrackInfo\?r=0\.\d+&sn=51194307&phone=$/);
    expect(init).toMatchObject({ method: 'GET', redirect: 'manual',
      headers: { 'X-Requested-With': 'XMLHttpRequest', Referer: SHENGFENG_PAGE, 'User-Agent': 'SyntheticHost/1' } });
    expect(new Headers(init!.headers).has('cookie')).toBe(false);
    expect(shengfengLookupUrl('AB 1/2', 0.5)).toBe('https://w3o-csp.sfwl.net/Search/GetTrackInfo?r=0.5&sn=AB%25201%252F2&phone=');
    expect(result).toMatchObject({ status: 'delivered', current_stage: 'delivered', current_stage_source: 'carrier_map',
      last_status_text: '【福建盛丰运营部】已签收', last_update: null, last_update_local: '2026-11-24T16:35:00' });
  });

  it('keeps wall clocks, towns, sites and the waybill\'s signer without the recipient\'s mobile, staff or phones', () => {
    const result = parseShengfeng(fixture('delivered.json'), DELIVERED);
    expect(result.events!.map(event => [event.local_time, event.provider_code, event.description, event.location, event.stage])).toEqual([
      ['2026-11-24T16:35:00', '签收', '【福建盛丰运营部】已签收', '安庆', 'delivered'],
      ['2026-11-07T09:53:00', '在途', '【福建盛丰运营部】已发车，起运地【福建.福州】，下一站【安庆】', '福州', 'in_transit'],
      ['2026-11-06T20:49:00', '提货', '【福建盛丰运营部】已录单，目的地【安徽.安庆】', '福州', 'accepted'],
    ]);
    expect(result.events!.every(event => event.local_time && !event.time)).toBe(true);
    expect(result).toMatchObject({ signed_by: '测试签收人一', receiver_address: '安庆' });
    expect(viewerText(result)).not.toMatch(/测试签收人/);
    expect(JSON.stringify(result)).not.toMatch(/测试签收人二|测试员工|13000000009|0591|电话|漆包线|1551/);
  });

  it('cuts the signer and phones from any trace', () => {
    expect(shengfengWording('【某部】已签收，签收人【某人】')).toBe('【某部】已签收');
    expect(shengfengWording('【某部】已签收，签收人：某人，谢谢')).toBe('【某部】已签收，谢谢');
    expect(shengfengWording('【某部】已录单，目的地【安徽.安庆】,查询电话【0591-00000000】')).toBe('【某部】已录单，目的地【安徽.安庆】');
    expect(shengfengWording('【某部】已到达，联系电话：13000000001')).toBe('【某部】已到达');
    expect(shengfengWording('【某部】派送中（13000000002）')).toBe('【某部】派送中');
  });

  it('leaves out the rows the page hides and clocks that are unset', () => {
    const result = parseShengfeng(waybills(([waybill]) => {
      const [first] = waybill!.traces;
      waybill!.traces.push({ ...first, status: 'GPS', opBizDate: '2026-11-08 10:00:00', opRemarks: '车辆位置【合肥】', opCity: '合肥' },
        { ...first, status: '下线跟踪', opBizDate: '2026-11-08 11:00:00', opRemarks: '下线跟踪', opCity: '合肥' },
        { ...first, status: '到达', opBizDate: '0001-01-01 00:00:00', opRemarks: '【安庆】已到达', opCity: '安庆' });
    }), DELIVERED);
    expect(result.events!.map(event => event.provider_code)).toEqual(['签收', '在途', '提货']);
  });

  it('reports the six-month notice as not found, and an empty list as no history', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(response(raw('not-found.json')));
    await expect(new ShengfengTracker({ fetcher }).fetch('12345678')).rejects.toMatchObject({ kind: 'not_found' });
    const empty = vi.fn<typeof fetch>().mockResolvedValue(response(raw('empty-list.json')));
    const error = await new ShengfengTracker({ fetcher: empty }).fetch('60153976').catch((caught: unknown) => caught);
    expect(error).toMatchObject({ kind: 'indeterminate', name: 'NoHistoryError' });
    expect((error as { reason?: string }).reason).toBeUndefined();
    expect(() => parseShengfeng(waybills(([waybill]) => { waybill!.traces = []; }), DELIVERED))
      .toThrowError(expect.objectContaining({ name: 'NoHistoryError', reason: 'listed' }));
  });

  it('never reads another notice, another waybill, a page or a refusal as not found', async () => {
    for (const reply of [{ data: null, msg: '系统繁忙，请稍后再试', state: false }, { data: null, msg: null, state: false },
      { data: '[]', msg: '仅支持近6个月的运单查询。', state: false },
      waybills(([waybill]) => { waybill!.sheetNo = '51194308'; }),
      waybills(list => { list.push({ ...list[0]!, traces: [] }); }),
      waybills(([waybill]) => { waybill!.traces[1]!.sheetNo = '51194308'; })]) {
      expect(() => parseShengfeng(reply, DELIVERED)).toThrowError(expect.objectContaining({ kind: 'indeterminate' }));
    }
    for (const reply of [{ data: '[{', msg: null, state: true }, { data: '{}', msg: null, state: true }, { data: null, msg: null, state: true },
      { state: 'ok' }, waybills(([waybill]) => { waybill!.traces[1]!.opBizDate = '2026-11-31 09:53:00'; }),
      waybills(([waybill]) => { (waybill as Record<string, unknown>).traces = {}; }), [], 'ok']) {
      expect(() => parseShengfeng(reply, DELIVERED)).toThrowError(expect.objectContaining({ kind: 'schema' }));
    }
    expect(() => shengfengJson('<html><title>Just a moment...</title></html>')).toThrowError(expect.objectContaining({ kind: 'challenge' }));
    expect(() => shengfengJson('<html><body>maintenance</body></html>')).toThrowError(expect.objectContaining({ kind: 'transport' }));
    expect(() => shengfengJson('{"state":')).toThrowError(expect.objectContaining({ kind: 'schema' }));
    for (const [status, kind] of [[403, 'challenge'], [404, 'transport'], [302, 'transport'], [429, 'rate_limited']] as const) {
      const fetcher = vi.fn<typeof fetch>().mockResolvedValue(response('', status));
      await expect(new ShengfengTracker({ fetcher }).fetch(DELIVERED)).rejects.toMatchObject({ kind });
      expect(fetcher).toHaveBeenCalledOnce();
    }
    for (const number of ['511', 'SFWL', '1'.repeat(31)]) {
      expect(() => normalizeShengfengNumber(number)).toThrowError(expect.objectContaining({ kind: 'invalid_input' }));
    }
  });

  it('sends a read that failed to reach the site once more', async () => {
    const fetcher = vi.fn<typeof fetch>().mockRejectedValueOnce(new TypeError('fetch failed')).mockResolvedValueOnce(response(raw('delivered.json')));
    await expect(new ShengfengTracker({ fetcher }).fetch(DELIVERED, { budgetMs: 5000 })).resolves.toMatchObject({ status: 'delivered' });
    expect(fetcher).toHaveBeenCalledTimes(2);
  });

  it('maps the trace statuses and leaves others without a stage', () => {
    expect(statusMap.stage('提货', '')).toBe('accepted');
    expect(statusMap.stage('在途', '')).toBe('in_transit');
    expect(statusMap.stage('签收', '')).toBe('delivered');
    expect(statusMap.stage('异常', '')).toBeUndefined();
    const result = parseShengfeng(waybills(([waybill]) => {
      waybill!.traces.splice(2, 0, { ...waybill!.traces[1], status: '异常', opBizDate: '2026-11-10 08:00:00', opRemarks: '【安庆】货物异常', opCity: '安庆' });
    }), DELIVERED);
    const odd = result.events!.find(event => event.provider_code === '异常');
    expect(odd).toMatchObject({ local_time: '2026-11-10T08:00:00', description: '【安庆】货物异常', location: '安庆' });
    expect(odd!.stage).toBeUndefined();
    expect(result.current_stage).toBe('delivered');
  });

  it('is not detected and tracks on explicit selection', async () => {
    expect(detectCarrierMatch(DELIVERED).candidates ?? []).not.toContain('shengfeng-logistics');
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(response(raw('delivered.json')));
    const tracked = await createTracker({ fetcher, env: {}, providers: [] }).track({ carrier: 'shengfeng-logistics', number: DELIVERED });
    expect(tracked.source).toBe('shengfeng-logistics');
    expect(tracked.result.status).toBe('delivered');
  });
});
