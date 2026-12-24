import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { viewerText } from '../../testing/viewerText.js';
import { adapter, SZXPWL_LOOKUP } from './adapter.js';
import { normalizeSzxpwlNumber, parseSzxpwl, szxpwlWording } from './parser.js';
import { statusMap, szxpwlStage } from './status.js';
import numbers from './numbers.json' with { type: 'json' };
import statuses from './statuses.json' with { type: 'json' };

const fixture = (name: string) => readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8');
const delivered = fixture('delivered.json');
const notFound = fixture('not-found.json');
const number = numbers.records[0]!.number;
const READ_AT = Date.parse('2026-11-29T12:00:00Z');
const parse = (body: string, raw = number) => parseSzxpwl(JSON.parse(body), raw, READ_AT);
const rows = (...lines: string[]) => JSON.stringify({ code: 200, message: lines.map((line) => `${line}<br>`).join('') });
const tracker = (fetcher: typeof fetch) => adapter({ fetcher, recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null,
  userAgent: 'SyntheticHost/1.0' });
const reply = (body: string, status = 200) => new Response(body, { status, headers: { 'Content-Type': 'text/html; charset=UTF-8' } });

describe('Xingpeng Logistics numbers', () => {
  it('takes letters and digits with a digit', () => {
    expect(normalizeSzxpwlNumber(` ${number.slice(0, 3)}-${number.slice(3)} `)).toBe(number);
    expect(normalizeSzxpwlNumber('xp106064')).toBe('XP106064');
    for (const raw of ['1060', 'ABCDEFG', `${number}/x`, '1'.repeat(31)]) {
      expect(() => normalizeSzxpwlNumber(raw)).toThrow(expect.objectContaining({ kind: 'invalid_input' }));
    }
  });
});

describe('Xingpeng Logistics tracker', () => {
  it('posts the number to the service the tracking page asks, through the supplied transport', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValueOnce(reply(delivered));
    const instance = tracker(fetcher);
    expect(instance).toMatchObject({ id: 'szxpwl', steps: ['direct', 'retry'], recordsSteps: true });
    const result = await instance.track({ number }, { budgetMs: 5000 });

    expect(fetcher).toHaveBeenCalledTimes(1);
    const [url, init] = fetcher.mock.calls[0]!;
    expect(String(url)).toBe(SZXPWL_LOOKUP);
    expect(String(url)).toBe('https://www.szxpwl.com/ajax_api.php?action=track');
    expect(init).toMatchObject({ method: 'POST', body: `the_no=${number}`, signal: expect.any(AbortSignal), headers: {
      'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8', 'User-Agent': 'SyntheticHost/1.0',
    } });
    expect(result).toMatchObject({ status: 'delivered', current_stage: 'delivered', current_stage_source: 'carrier_map',
      last_status_text: '已签收', last_update: '2022-11-11T10:23:01+08:00', last_update_local: '2022-11-11T10:23:01' });
  });

  it('reads the example newest first on the firm\'s clock, with the place an arrival names', () => {
    const { events = [] } = parse(delivered);
    expect(events.map((event) => [event.local_time, event.location, event.description, event.stage])).toEqual([
      ['2022-11-11T10:23:01', undefined, '已签收', 'delivered'],
      ['2022-11-11T08:03:44', undefined, '派送中', 'out_for_delivery'],
      ['2022-11-10T21:02:18', '北京', '货物到达北京', 'in_transit'],
      ['2022-11-08T03:02:56', undefined, '货物扫描装车即将发往【北京分拨中心】', 'in_transit'],
      ['2022-11-07T23:12:36', '深圳机场分部', '货物到达【深圳机场分部】', 'in_transit'],
      ['2022-11-07T18:23:15', undefined, '已收到货物', 'accepted'],
    ]);
    expect(events.every((event) => event.time_zone === 'Asia/Shanghai' && event.time_zone_basis === 'carrier')).toBe(true);
  });

  it('drops a clause that names a courier, a signer or a phone, and reads them into the owner\'s fields', () => {
    // Synthetic rows in the service's shape, with a placeholder name and phone.
    expect(szxpwlWording('派送中，派送员：某某，电话13800000000')).toBe('派送中');
    expect(szxpwlWording('已签收，签收人：某某')).toBe('已签收');
    const body = rows('2022-11-11 08:03:44　派送中，派送员：李某某，电话13800000000', '2022-11-11 10:23:01　已签收（签收人：张某某）');
    const result = parse(body);
    expect((result.events ?? []).map((event) => event.description)).toEqual(['已签收', '派送中']);
    expect(JSON.stringify(result.events)).not.toMatch(/某某|13800000000|派送员|签收人/);
    expect(result).toMatchObject({ signed_by: '张某某', courier_name: '李某某', courier_phone: '13800000000' });
    for (const detail of ['张某某', '李某某', '13800000000']) expect(viewerText(result)).not.toContain(detail);
    for (const field of ['signed_by', 'courier_name', 'courier_phone']) expect(parse(delivered)).not.toHaveProperty(field);
  });

  it('stages every recorded wording', () => {
    for (const entry of statuses.entries) expect(szxpwlStage(entry.wording.replace('…', '【北京分拨中心】'))?.stage).toBe(entry.stage);
    expect(statusMap.stage(null, '已签收')).toBe('delivered');
  });

  it('reads the tracker\'s not-found answer as not found', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValueOnce(reply(notFound));
    await expect(tracker(fetcher).track({ number: 'ZZQ7319X' })).rejects.toMatchObject({ kind: 'not_found' });
  });

  it('does not take a refusal, a changed reply or a verification page for a missing shipment', async () => {
    expect(() => parse('{"code": 201, "message": "请输入快递单号"}')).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    expect(() => parse('{"code": 500, "message": "系统繁忙"}')).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    expect(() => parse('{"code": 200, "message": null}')).toThrow(expect.objectContaining({ kind: 'schema' }));
    expect(() => parse(delivered.replace('2022-11-11 10:23:01', '2022-02-30 10:23:01'))).toThrow(expect.objectContaining({ kind: 'schema' }));
    expect(() => parse(delivered.replace('2022-11-11 10:23:01', '昨天'))).toThrow(expect.objectContaining({ kind: 'schema' }));
    expect(() => parse('{"code": 200, "message": ""}')).toThrow(expect.objectContaining({ name: 'NoHistoryError', reason: 'listed' }));
    const challenged = vi.fn<typeof fetch>().mockResolvedValueOnce(reply('<html><head><title>Just a moment...</title></head></html>'));
    await expect(tracker(challenged).track({ number })).rejects.toMatchObject({ kind: 'challenge' });
    const malformed = vi.fn<typeof fetch>().mockResolvedValueOnce(reply('<html><body>Fatal error</body></html>'));
    await expect(tracker(malformed).track({ number })).rejects.toMatchObject({ kind: 'schema' });
    const limited = vi.fn<typeof fetch>().mockResolvedValueOnce(reply('', 429));
    await expect(tracker(limited).track({ number })).rejects.toMatchObject({ kind: 'rate_limited' });
    const down = vi.fn<typeof fetch>().mockResolvedValueOnce(reply('', 502));
    await expect(tracker(down).track({ number })).rejects.toMatchObject({ kind: 'transport' });
  });
});
