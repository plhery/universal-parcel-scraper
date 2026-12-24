import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { hasDirectHandoffAdapter } from '../../core/catalog/handoff.js';
import { recognitionCandidates } from '../../core/catalog/recognition.js';
import { detectCarrierMatch } from '../../core/detection/index.js';
import { createTracker } from '../../facade/index.js';
import { viewerText } from '../../testing/viewerText.js';
import { AneLogisticsTracker } from './adapter.js';
import { ANE_ENDPOINT, aneJson, normalizeAneNumber, parseAne } from './parser.js';
import numbers from './numbers.json' with { type: 'json' };
import { statusMap } from './status.js';
import statuses from './statuses.json' with { type: 'json' };

const NUMBER = '246813579123';
const fixture = () => JSON.parse(readFileSync(new URL('./fixtures/history.json', import.meta.url), 'utf8'));
const changed = (edit: (data: ReturnType<typeof fixture>) => void) => { const data = fixture(); edit(data); return data; };
const response = (data: unknown, status = 200) => new Response(JSON.stringify(data), { status });

describe('ANE Logistics guest adapter', () => {
  it('posts one whole waybill without ticket, cookie, bootstrap or account', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(response(fixture()));
    const result = await new AneLogisticsTracker({ fetcher, userAgent: 'SyntheticHost/1' }).fetch(` ${NUMBER} `, { budgetMs: 5000 });
    expect(result.events).toHaveLength(3); expect(fetcher).toHaveBeenCalledOnce();
    const [url, init] = fetcher.mock.calls[0]!; expect(url).toBe(ANE_ENDPOINT);
    expect(Object.fromEntries(new URLSearchParams(String(init!.body)))).toEqual({ billNo: NUMBER });
    expect(init).toMatchObject({ method: 'POST', redirect: 'manual', signal: expect.any(AbortSignal), headers: {
      Referer: 'https://www.ane56.com/self-detail.html', 'User-Agent': 'SyntheticHost/1',
    } });
    expect(new Headers(init!.headers).has('cookie')).toBe(false);
  });

  it('keeps local clocks, scan codes and partial provenance without staff/contact fields', () => {
    const data = fixture(); data.data[0].scanList.push(data.data[0].scanList[0]);
    const result = parseAne(data, NUMBER);
    expect(result).toMatchObject({ current_stage: 'in_transit', last_update: null, last_update_local: '2026-01-04T11:12:13' });
    // The list goes back to the receipt.
    expect(result.history_truncated).toBeUndefined();
    expect(parseAne(changed(d => { d.data[0].scanList.shift(); }), NUMBER).history_truncated).toBe(true);
    expect(result.events).toHaveLength(3);
    expect(result.events!.map(event => event.local_time)).toEqual(['2026-01-04T11:12:13', '2026-01-03T10:12:13', '2026-01-02T09:03:04']);
    expect(result.events!.map(event => event.provider_code)).toEqual(['UNLOAD_IN', 'DEPARTURE_S', 'GOT']);
    expect(result.events!.every(event => !event.time && event.stage_source === 'carrier_map')).toBe(true);
    expect(JSON.stringify(result)).not.toMatch(/PRIVATE CONTACT|2026-11-14|createTime|contact/);
  });

  it('preserves adjacent actions with the same category through the public facade', async () => {
    const data = fixture(); data.data[0].scanList.push({ operateTime: '2026-01-04 11:12:20', scanType: 'DEPARTURE_C', city: 'SYNTHETIC HUB' });
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(response(data));
    const result = await createTracker({ fetcher, env: {}, providers: [] }).track({ carrier: 'ane-logistics', number: NUMBER });
    expect(result.result.events).toHaveLength(4);
    expect(result.result.events.slice(0, 2).map(event => event.provider_code)).toEqual(['DEPARTURE_C', 'UNLOAD_IN']);
  });

  it('gives the day the page expects the freight until it is delivered', () => {
    const planned = (day: unknown, code?: string) => changed(d => { d.data[0].wayBillInfo.planArriveTime = day; if (code) d.data[0].scanList.push({ operateTime: '2026-01-05 09:00:00', scanType: code, city: 'SYNTHETIC TOWN' }); });
    expect(parseAne(planned('2026-01-06'), NUMBER).expected_delivery).toBe('2026-01-06');
    expect(parseAne(planned('2026-01-06', 'SIGN'), NUMBER)).toMatchObject({ current_stage: 'delivered', expected_delivery: null });
    for (const day of [null, '', '2026-02-30', '06/01']) expect(parseAne(planned(day), NUMBER).expected_delivery, String(day)).toBeNull();
  });

  it('requires both whole identities and one unique record', () => {
    for (const data of [changed(d => { d.data[0].billno = '135792468123'; }),
      changed(d => { d.data[0].wayBillInfo.ewbNo = '135792468123'; }),
      changed(d => { d.data.push(d.data[0]); }), changed(d => { delete d.data[0].wayBillInfo.ewbNo; })]) {
      expect(() => parseAne(data, NUMBER)).toThrowError(expect.objectContaining({ kind: 'schema' }));
    }
  });

  it('does not mix the separate PDD service into the ordinary scan contract', () => {
    for (const data of [changed(d => { d.data[0].wayBillInfo.ecId = 398; }),
      changed(d => { d.data[0].scanListPDD = [{ operationTime: '2026-01-04 00:00:00' }]; })]) {
      expect(() => parseAne(data, NUMBER)).toThrowError(expect.objectContaining({ kind: 'indeterminate', reason: 'unsupported_service' }));
    }
  });

  it('keeps empty or unsuccessful replies inconclusive and verification distinct', () => {
    for (const data of [{ success: true, errorCode: 200, data: [] },
      { success: true, errorCode: 200, data: [{ billno: NUMBER, wayBillInfo: null, scanList: null }] },
      changed(d => { d.data[0].scanList = []; }), { success: false, errorCode: 500 }]) {
      expect(() => parseAne(data, NUMBER)).toThrowError(expect.objectContaining({ kind: 'indeterminate' }));
    }
    expect(() => parseAne({ success: false, errorCode: 400, message: '验证码错误' }, NUMBER)).toThrowError(expect.objectContaining({ kind: 'challenge' }));
    expect(() => aneJson('<html>verification</html>')).toThrowError(expect.objectContaining({ kind: 'challenge' }));
    expect(() => aneJson('not JSON')).toThrowError(expect.objectContaining({ kind: 'schema' }));
  });

  it('rejects impossible dates and malformed histories', () => {
    for (const data of [changed(d => { d.data[0].scanList[0].operateTime = '2026-02-30 00:00:00'; }),
      changed(d => { d.data[0].scanList[0].city = {}; }),
      changed(d => { d.data[0].scanList = Array(2001).fill(d.data[0].scanList[0]); })]) {
      expect(() => parseAne(data, NUMBER)).toThrowError(expect.objectContaining({ kind: 'schema' }));
    }
  });

  it('reads a public waybill to its signature in the scans’ own words, with the courier of the round and who signed, without collectors, branches\' phones or hotlines', () => {
    const [, { number }] = numbers.records as { number: string }[] as [unknown, { number: string }];
    const result = parseAne(JSON.parse(readFileSync(new URL('./fixtures/delivered.json', import.meta.url), 'utf8')), number);
    expect(result).toMatchObject({ status: 'delivered', current_stage: 'delivered', last_status_text: '您的快件由本人签收' });
    expect(result.history_truncated).toBeUndefined();
    expect(result.events!.every(event => event.stage && event.stage_source === 'carrier_map')).toBe(true);
    expect(result.events!.map(event => event.description)).toEqual(expect.arrayContaining(['【漳州市】快件交给网点：【龙海东园普洛斯S】，派件员，正在派送途中',
      '【漳州市】班车已到达【龙海东园普洛斯S】', '【漳州市】快件到达【龙海东园普洛斯S】']));
    expect(result.events!.at(-1)).toMatchObject({ stage: 'accepted', provider_code: 'GOT', location: '长沙市' });
    expect(result).toMatchObject({ signed_by: '本人', courier_name: '示例', courier_phone: '13800000000' });
    expect(viewerText(result)).not.toMatch(/示例|\d{11}/);
    expect(JSON.stringify(result.events)).not.toMatch(/示例|\d{11}|95344|商家/);
    expect(JSON.stringify(result)).not.toMatch(/95344|商家/);
  });

  it('leaves unfamiliar scans and a signature that speaks of a return unmapped', () => {
    const scan = (scanType: string, desc?: string, nodeCategory?: string) => parseAne(changed(d => { Object.assign(d.data[0].scanList[2], { scanType, desc, nodeCategory }); }), NUMBER).events![0]!;
    expect(scan('NEW_SCAN')).toMatchObject({ description: 'NEW_SCAN', provider_code: 'NEW_SCAN' });
    expect(scan('NEW_SCAN').stage).toBeUndefined();
    expect(scan('NEW_SCAN', undefined, '运输中').description).toBe('运输中 · NEW_SCAN');
    expect(scan('SIGN', '退回件已由寄件人签收').stage).toBeUndefined();
    expect(scan('SIGN', '您的快件由本人签收').stage).toBe('delivered');
    for (const { code, wording, stage } of statuses.entries) expect(statusMap.stage(code, wording), code).toBe(stage);
  });

  it.each([[403, 'challenge'], [404, 'transport'], [429, 'rate_limited']] as const)('preserves HTTP %i without retrying the challenge', async (status, kind) => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(response({}, status));
    await expect(new AneLogisticsTracker({ fetcher }).fetch(NUMBER)).rejects.toMatchObject({ kind });
    expect(fetcher).toHaveBeenCalledOnce();
  });

  it('honors caller cancellation before any request', () => {
    const controller = new AbortController(); controller.abort(); const never = vi.fn();
    expect(() => new AneLogisticsTracker({ fetcher: never }).fetch(NUMBER, { signal: controller.signal })).toThrow();
    expect(never).not.toHaveBeenCalled();
  });

  it('makes explicit selections usable without claiming all twelve-digit issuers', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(response(fixture()));
    const result = await createTracker({ fetcher, env: {}, providers: [] }).track({ carrier: 'ane-logistics', number: NUMBER });
    expect(result.source).toBe('ane-logistics');
    expect(result.result.events).toHaveLength(3);
    expect(hasDirectHandoffAdapter('ane-logistics', NUMBER)).toBe(true);
    expect(hasDirectHandoffAdapter('ane-logistics', 'RR000000005CN')).toBe(false);
    expect(hasDirectHandoffAdapter('ane-logistics', '024681357912')).toBe(false);
    expect(detectCarrierMatch(NUMBER).candidates ?? []).not.toContain('ane-logistics');
    expect(recognitionCandidates(NUMBER).map(candidate => candidate.carrier)).not.toContain('ane-logistics');
    for (const number of ['2468 13579123', '24681357912', '2468135791234', 'ANE246813579']) expect(() => normalizeAneNumber(number)).toThrow();
  });
});
