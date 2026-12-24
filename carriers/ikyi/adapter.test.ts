import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { viewerText } from '../../testing/viewerText.js';
import { adapter, ikyiLookupUrl } from './adapter.js';
import { ikyiWording, normalizeIkyiNumber, parseIkyi } from './parser.js';
import { ikyiStage, statusMap } from './status.js';
import numbers from './numbers.json' with { type: 'json' };
import statuses from './statuses.json' with { type: 'json' };

const fixture = (name: string) => readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8');
const delivered = fixture('delivered.json');
const notFound = fixture('not-found.json');
const number = numbers.records[0]!.number;
const READ_AT = Date.parse('2026-11-29T12:00:00Z');
const parse = (body: string, raw = number) => parseIkyi(JSON.parse(body), raw, READ_AT);
const tracker = (fetcher: typeof fetch) => adapter({ fetcher, recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null,
  userAgent: 'SyntheticHost/1.0' });
const reply = (body: string, status = 200) => new Response(body, { status, headers: { 'Content-Type': 'application/json; charset=utf-8' } });

describe('Kuaiyi Logistics numbers', () => {
  it('takes letters and digits with a digit', () => {
    expect(normalizeIkyiNumber(' s2308-160498 ')).toBe(number);
    for (const raw of ['S23', 'ABCDEFG', `${number}/x`, 'S'.repeat(20) + '1'.repeat(11)]) {
      expect(() => normalizeIkyiNumber(raw)).toThrow(expect.objectContaining({ kind: 'invalid_input' }));
    }
  });
});

describe('Kuaiyi Logistics tracker', () => {
  it('asks the service the tracking page asks, with the page\'s key, through the supplied transport', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValueOnce(reply(delivered));
    const instance = tracker(fetcher);
    expect(instance).toMatchObject({ id: 'ikyi', steps: ['direct', 'retry'], recordsSteps: true });
    const result = await instance.track({ number }, { budgetMs: 5000 });

    expect(fetcher).toHaveBeenCalledTimes(1);
    const [url, init] = fetcher.mock.calls[0]!;
    expect(String(url)).toBe(ikyiLookupUrl(number));
    expect(String(url)).toBe(`http://www.i-kyi.com/openapi/findtrace?orderNo=${number}`);
    expect(init).toMatchObject({ method: 'GET', signal: expect.any(AbortSignal), headers: {
      ApiKey: 'E5E95FCD4ACB42A28DD84670276F7480', Version: '1', 'User-Agent': 'SyntheticHost/1.0', // gitleaks:allow
    } });
    expect(result).toMatchObject({ status: 'delivered', current_stage: 'delivered', current_stage_source: 'carrier_map',
      last_status_text: '已签收', last_update: '2023-08-26T17:08:00+08:00', last_update_local: '2023-08-26T17:08:00' });
  });

  it('reads the example newest first on the firm\'s clock, the withdrawn delivery included', () => {
    const { events = [] } = parse(delivered);
    expect(events.map((event) => [event.local_time, event.description, event.stage])).toEqual([
      ['2023-08-26T17:08:00', '已签收', 'delivered'],
      ['2023-08-26T10:08:00', '已到达', 'in_transit'],
      ['2023-08-25T18:59:00', '预计8/26送', undefined],
      ['2023-08-24T16:51:00', '预计8/25送', undefined],
      ['2023-08-24T16:51:00', '撤回到运输中', 'in_transit'],
      ['2023-08-24T16:51:00', '撤回到已到达', 'in_transit'],
      ['2023-08-24T16:49:00', '已签收', 'delivered'],
      ['2023-08-24T10:49:00', '已到达', 'in_transit'],
      ['2023-08-17T09:45:00', '配载运单', 'in_transit'],
      ['2023-08-16T19:05:00', '发车', 'in_transit'],
    ]);
    expect(events.every((event) => event.time_zone === 'Asia/Shanghai' && event.time_zone_basis === 'carrier')).toBe(true);
  });

  it('drops the truck and the driver a loading row names, and any signer or phone', () => {
    // Synthetic rows in the service's shape, with placeholder names, plate and phone.
    expect(ikyiWording('配载运单,车辆沪A00000,司机:某某')).toEqual({ description: '配载运单' });
    expect(ikyiWording('配载运单,车辆,司机:')).toEqual({ description: '配载运单' });
    expect(ikyiWording('已签收，签收人：某某 13800000000')).toEqual({ description: '已签收' });
    const body = JSON.stringify({ IsSuccess: true, Message: '', StatusCode: 200, Data: { Tracks: [
      { OperationOn: '2023-08-17 09:45', Remark: '配载运单,车辆沪A00000,司机:某某' },
    ] } });
    expect(JSON.stringify(parse(body))).not.toMatch(/沪A00000|某某|司机/);
  });

  it('reads who signed', () => {
    const result = parse(JSON.stringify({ IsSuccess: true, Message: '', StatusCode: 200, Data: { Tracks: [
      { OperationOn: '2023-08-26 17:08', Remark: '已签收，签收人：某某 13800000000' },
    ] } }));
    expect(result.signed_by).toBe('某某');
    expect(viewerText(result)).not.toMatch(/某某|13800000000/);
  });

  it('stages every recorded wording', () => {
    for (const entry of statuses.entries) expect(ikyiStage(entry.wording.replace('…', '8/26'))?.stage).toBe(entry.stage);
    expect(statusMap.stage(null, '已签收')).toBe('delivered');
  });

  it('reads a successful reply with no row as not found', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValueOnce(reply(notFound));
    await expect(tracker(fetcher).track({ number: 'QX9Z7Y5W3V1' })).rejects.toMatchObject({ kind: 'not_found' });
  });

  it('does not take a refusal, a changed reply or a verification page for a missing shipment', async () => {
    expect(() => parse('{"IsSuccess":false,"Message":"ApiKey无效","StatusCode":401,"Data":null}'))
      .toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    expect(() => parse('{"IsSuccess":true,"Message":"","StatusCode":200,"Data":null}')).toThrow(expect.objectContaining({ kind: 'schema' }));
    expect(() => parse(delivered.replace('2023-08-26 17:08', '2023-02-30 17:08'))).toThrow(expect.objectContaining({ kind: 'schema' }));
    expect(() => parse(delivered.replace('2023-08-26 17:08', '昨天'))).toThrow(expect.objectContaining({ kind: 'schema' }));
    const blank = JSON.stringify({ IsSuccess: true, Message: '', StatusCode: 200, Data: { Tracks: [{ OperationOn: '2023-08-17 09:45', Remark: '' }] } });
    expect(() => parse(blank)).toThrow(expect.objectContaining({ name: 'NoHistoryError', reason: 'listed' }));
    const challenged = vi.fn<typeof fetch>().mockResolvedValueOnce(reply('<html><head><title>Just a moment...</title></head></html>'));
    await expect(tracker(challenged).track({ number })).rejects.toMatchObject({ kind: 'challenge' });
    const malformed = vi.fn<typeof fetch>().mockResolvedValueOnce(reply('<html><body>Runtime Error</body></html>'));
    await expect(tracker(malformed).track({ number })).rejects.toMatchObject({ kind: 'schema' });
    const limited = vi.fn<typeof fetch>().mockResolvedValueOnce(reply('', 429));
    await expect(tracker(limited).track({ number })).rejects.toMatchObject({ kind: 'rate_limited' });
    const down = vi.fn<typeof fetch>().mockResolvedValueOnce(reply('', 502));
    await expect(tracker(down).track({ number })).rejects.toMatchObject({ kind: 'transport' });
  });
});
