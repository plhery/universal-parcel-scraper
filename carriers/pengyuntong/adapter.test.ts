import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { viewerText } from '../../testing/viewerText.js';
import { adapter, parsePengyuntong, parsePengyuntongSearch, pengyuntongDetailUrl, pengyuntongSearchUrl } from './adapter.js';
import { pengyuntongStage, statusMap } from './status.js';
import numbers from './numbers.json' with { type: 'json' };

const NUMBER = numbers.records[0]!.number;
const WAYBILL_ID = '29d52673-36b0-4e83-8e01-c6cc1a981810';
const READ_AT = Date.parse('2026-11-29T12:00:00Z');
const page = (name: 'search' | 'delivered' | 'not-found') => readFileSync(new URL(`./fixtures/${name}.html`, import.meta.url), 'utf8');
const parse = (html = page('delivered'), number = NUMBER, readAt = READ_AT) => parsePengyuntong(html, number, readAt);
const host = (fetcher: typeof fetch) => adapter({ fetcher, recorder: NOOP_RECORDER, userAgent: 'SyntheticHost/1.0' } as never);

describe('Pengyuntong Freight on Puhuasoft\'s 3PL waybill query', () => {
  it('opens the search page under the firm\'s client id, then the detail page it frames, through the supplied transport', async () => {
    const fetcher = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(new Response(page('search'), { status: 200 }))
      .mockResolvedValueOnce(new Response(page('delivered'), { status: 200 }));
    const instance = host(fetcher);
    expect(instance).toMatchObject({ id: 'pengyuntong', steps: ['direct', 'retry'], recordsSteps: true });
    expect(instance.recognize).toBeUndefined();
    await expect(instance.track({ number: NUMBER }, { budgetMs: 5000 })).resolves.toMatchObject({ current_stage: 'delivered' });
    const [[searchUrl, searchInit], [detailUrl, detailInit]] = fetcher.mock.calls as [[string, RequestInit], [string, RequestInit]];
    expect(String(searchUrl)).toBe(`http://3pl.56news.cn/search_result.aspx?id=342&values=${NUMBER}`);
    expect(String(searchUrl)).toBe(pengyuntongSearchUrl(NUMBER));
    expect(String(detailUrl)).toBe(`http://3pl.56news.cn/kf-Equery/Trackdetail.aspx?pguid=${WAYBILL_ID}&id=342`);
    expect(String(detailUrl)).toBe(pengyuntongDetailUrl(WAYBILL_ID));
    expect(searchInit).toMatchObject({ method: 'GET', signal: expect.any(AbortSignal), headers: { 'User-Agent': 'SyntheticHost/1.0' } });
    expect(detailInit).toMatchObject({ method: 'GET', signal: expect.any(AbortSignal), headers: { Referer: String(searchUrl) } });
  });

  it('reads the test waybill newest first, on China\'s clock, with its destination and without the branch\'s contacts', () => {
    const result = parse();
    expect(result).toEqual(expect.objectContaining({ status: 'delivered', current_stage: 'delivered', current_stage_source: 'carrier_map',
      last_status_text: '货物已签收', last_update: '2024-05-13T15:22:00+08:00', last_update_local: '2024-05-13T15:22:00', expected_delivery: null, receiver_address: '宁波市' }));
    expect(result).not.toHaveProperty('signed_by');
    expect(result.events!.map((event) => [event.local_time, event.location, event.description, event.stage])).toEqual([
      ['2024-05-13T15:22:00', undefined, '货物已签收', 'delivered'],
      ['2024-05-13T08:10:00', undefined, '货物正在派送中', 'out_for_delivery'],
      ['2024-05-12T11:15:00', undefined, '客户13号收货', 'in_transit'],
      ['2024-05-10T08:20:00', undefined, '预约车牌送货', 'in_transit'],
      ['2024-05-09T18:10:00', undefined, '到目的仓', 'in_transit'],
      ['2024-05-08T12:13:00', undefined, '运输途中', 'in_transit'],
      ['2024-05-08T06:00:00', undefined, '从深圳配载中心发车', 'in_transit'],
      ['2024-05-08T01:10:00', undefined, '装车配载', 'in_transit'],
      ['2024-05-07T22:33:00', '深圳 西丽', '已开单入库', 'accepted'],
    ]);
    expect(result.events!.every((event) => event.time_zone === 'Asia/Shanghai' && event.time_zone_basis === 'carrier'
      && event.stage_source === 'carrier_map')).toBe(true);
    const text = JSON.stringify(result);
    for (const unread of ['签收人', '0574', '物流园']) expect(text).not.toContain(unread);
  });

  it('reads who signed for a delivered waybill', () => {
    const signed = page('delivered').replace('<span id="Label1"></span>', '<span id="Label1">示例甲</span>');
    expect(parse(signed).signed_by).toBe('示例甲');
    expect(viewerText(parse(signed))).not.toContain('示例甲');
    expect(parse(signed.replace('货物已签收', '到目的仓'))).not.toHaveProperty('signed_by');
    expect(parse(page('delivered').replace('>宁波市<', '>-<'))).not.toHaveProperty('receiver_address');
  });

  it('keeps the wall clock alone on a row dated after the read', () => {
    const result = parse(page('delivered'), NUMBER, Date.parse('2024-05-13T00:00:00Z'));
    expect(result.events![0]).toMatchObject({ local_time: '2024-05-13T15:22:00', description: '货物已签收' });
    expect(result.events![0]!.time).toBeUndefined();
    expect(result.last_update).toBeNull();
    expect(result.events!.at(-1)!.time).toBe('2024-05-07T22:33:00+08:00');
  });

  it('reads the search page\'s frame, its not-found message, and answers only for the number asked', () => {
    expect(parsePengyuntongSearch(page('search'))).toBe(WAYBILL_ID);
    expect(() => parsePengyuntongSearch(page('not-found'))).toThrow(expect.objectContaining({ kind: 'not_found' }));
    const refused = page('search').replace('<span id="lblMessage"></span>', '<span id="lblMessage">请输入正确的单号</span>');
    expect(() => parsePengyuntongSearch(refused)).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    const otherClient = page('search').replace('&amp;id=342', '&amp;id=343');
    expect(() => parsePengyuntongSearch(otherClient)).toThrow(expect.objectContaining({ kind: 'schema' }));
    const otherDetail = page('delivered').replace(`color: White;">${NUMBER}</span>`, 'color: White;">ZZ0000000000</span>');
    expect(() => parse(otherDetail)).toThrow(expect.objectContaining({ kind: 'schema' }));
    expect(() => parse(page('delivered'), '2-4')).toThrow(expect.objectContaining({ kind: 'invalid_input' }));
  });

  it('reads a changed page as a changed reply, and a browser check as a challenge', async () => {
    expect(() => parsePengyuntongSearch('<html><body>维护中</body></html>')).toThrow(expect.objectContaining({ kind: 'schema' }));
    expect(() => parse('<html><body>维护中</body></html>')).toThrow(expect.objectContaining({ kind: 'schema' }));
    const badClock = page('delivered').replace('2024/5/8', '2024/2/30');
    expect(() => parse(badClock)).toThrow(expect.objectContaining({ kind: 'schema' }));
    const check = '<html><head><title>Just a moment...</title></head><body>cf-turnstile</body></html>';
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(new Response(check, { status: 200 }));
    await expect(host(fetcher).track({ number: NUMBER }, { budgetMs: 5000 })).rejects.toMatchObject({ kind: 'challenge' });
  });

  it('reads a moved route as unavailable and a throttle as rate limited', async () => {
    const moved = vi.fn<typeof fetch>().mockResolvedValue(new Response('', { status: 302, headers: { Location: '/' } }));
    await expect(host(moved).track({ number: NUMBER }, { budgetMs: 5000 })).rejects.toMatchObject({ kind: 'transport' });
    const throttled = vi.fn<typeof fetch>().mockResolvedValue(new Response('', { status: 429 }));
    await expect(host(throttled).track({ number: NUMBER }, { budgetMs: 5000 })).rejects.toMatchObject({ kind: 'rate_limited' });
  });

  it('maps the firm\'s wordings', () => {
    expect(pengyuntongStage('从深圳配载中心发车')).toEqual({ stage: 'in_transit', source: 'carrier_map' });
    expect(pengyuntongStage('客户13号收货')).toEqual({ stage: 'in_transit', source: 'carrier_map' });
    expect(statusMap.stage(null, '货物正在派送中')).toBe('out_for_delivery');
    expect(statusMap.gaps).toEqual([]);
  });
});
