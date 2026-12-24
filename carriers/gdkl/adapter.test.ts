import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { viewerText } from '../../testing/viewerText.js';
import { adapter, GDKL_QUERY } from './adapter.js';
import { gdklWording, normalizeGdklNumber, parseGdkl } from './parser.js';
import { gdklStage, statusMap } from './status.js';
import statuses from './statuses.json' with { type: 'json' };

const fixture = (name: string) => readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8');
const sample = fixture('sample.html');
const notFound = fixture('not-found.html');
const number = '1000001';
const tracker = (fetcher: typeof fetch) => adapter({ fetcher, recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });
const reply = (body: string, status = 200) => new Response(body, { status, headers: { 'Content-Type': 'text/html; charset=utf-8' } });

describe('Kuailong Logistics numbers', () => {
  it('takes a waybill number in letters and digits', () => {
    expect(normalizeGdklNumber(' 100 0001 ')).toBe(number);
    for (const raw of ['1234', 'ABCDEFGH', `${number}/x`, '1'.repeat(31)]) {
      expect(() => normalizeGdklNumber(raw)).toThrow(expect.objectContaining({ kind: 'invalid_input' }));
    }
  });
});

describe('Kuailong Logistics tracker', () => {
  it('posts the number to the query the site\'s waybill page calls', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValueOnce(reply(sample));
    const result = await tracker(fetcher).track({ number });

    expect(fetcher).toHaveBeenCalledTimes(1);
    const [url, init] = fetcher.mock.calls[0]!;
    expect(String(url)).toBe(GDKL_QUERY);
    expect(String(url)).toBe('http://www.gdkuailong.com/?c=plugin&pluginid=kd100');
    expect(init?.method).toBe('POST');
    expect(String(init?.body)).toBe(`ordernum=${number}`);
    expect(result).toMatchObject({
      status: 'in_transit', current_stage: 'in_transit', current_stage_source: 'carrier_map',
      last_status_text: '测试', last_update: '2025-12-26T12:50:00+08:00', last_update_local: '2025-12-26T12:50:00',
    });
  });

  it('reads the rows newest first on the branches\' wall clock, with the place after the dash', () => {
    const { events = [] } = parseGdkl(sample, number);
    expect(events.map((event) => [event.local_time, event.time, event.time_zone_basis, event.location, event.description, event.stage])).toEqual([
      ['2025-12-26T12:50:00', '2025-12-26T12:50:00+08:00', 'carrier', undefined, '测试', undefined],
      ['2025-12-26T10:48:18', '2025-12-26T10:48:18+08:00', 'carrier', '广州', '已分流出库', 'in_transit'],
      ['2025-12-25T20:57:33', '2025-12-25T20:57:33+08:00', 'carrier', '广州', '已收件入库', 'accepted'],
    ]);
  });

  it('keeps the wording apart from the place, and drops contacts', () => {
    // Synthetic rows in the reply's layout.
    expect(gdklWording('已到达 - 深圳 宝安')).toEqual({ description: '已到达', location: '深圳 宝安' });
    expect(gdklWording('测试 -')).toEqual({ description: '测试' });
    expect(gdklWording('已签收，签收人【某某】 - 佛山')).toEqual({ description: '已签收', location: '佛山' });
    expect(gdklWording('派送中，司机：某某，电话：13800000000 - 广州')).toEqual({ description: '派送中', location: '广州' });
  });

  it('reads the driver of the round and who signed from the rows, and keeps them out of the wordings', () => {
    // Synthetic rows in the reply's layout.
    const round = '<li>2025-12-27 09:00:00 派送中，司机：某某，电话：13800000000 - 广州</li>';
    const signed = '<li>2025-12-27 15:00:00 已签收，签收人【李某】 - 广州</li>';
    const read = (rows: string) => parseGdkl(sample.replace('<ul class="kd100ul">', `<ul class="kd100ul">${rows}`), number);
    const result = read(signed + round);
    expect(result).toMatchObject({ current_stage: 'delivered', courier_name: '某某', courier_phone: '13800000000', signed_by: '李某' });
    expect(viewerText(result)).not.toMatch(/某|13800000000/);
    expect(read(round)).not.toHaveProperty('signed_by');
  });

  it('stages every recorded wording, and others by the shared rules', () => {
    for (const entry of statuses.entries) expect(statusMap.stage('', entry.wording)).toBe(entry.stage);
    expect(gdklStage('测试')).toBeNull();
    // Synthetic: a wording the map does not know falls to the shared rules.
    expect(gdklStage('货物已签收')?.stage).toBe('delivered');
  });

  it('reads 运单号不存在 as not found', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValueOnce(reply(notFound));
    await expect(tracker(fetcher).track({ number })).rejects.toMatchObject({ kind: 'not_found' });
  });

  it('does not take another number\'s reply, a changed reply, an empty one or a verification page for a missing shipment', async () => {
    expect(() => parseGdkl(sample, '1000002')).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    expect(() => parseGdkl('', number)).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    expect(() => parseGdkl(sample.replace('2025-12-26 10:48:18', '2025-02-30 10:48:18'), number))
      .toThrow(expect.objectContaining({ kind: 'schema' }));
    expect(() => parseGdkl(sample.replace('2025-12-26 10:48:18', '昨天'), number)).toThrow(expect.objectContaining({ kind: 'schema' }));
    expect(() => parseGdkl(sample.replace('<li>2025-12-25', '<li class="x">2025-12-25'), number)).toThrow(expect.objectContaining({ kind: 'schema' }));
    expect(() => parseGdkl(sample.replace('kd100ul', 'list'), number)).toThrow(expect.objectContaining({ kind: 'schema' }));
    expect(() => parseGdkl('<html><head><title>500 Internal Server Error</title></head></html>', number))
      .toThrow(expect.objectContaining({ kind: 'schema' }));
    expect(() => parseGdkl('<html><head><title>您的访问被阻止</title></head><body>安全防护由SamWAF提供</body></html>', number))
      .toThrow(expect.objectContaining({ kind: 'challenge' }));
    const challenged = vi.fn<typeof fetch>().mockResolvedValueOnce(reply('<html><head><title>Just a moment...</title></head></html>', 403));
    await expect(tracker(challenged).track({ number })).rejects.toMatchObject({ kind: 'challenge' });
    const limited = vi.fn<typeof fetch>().mockResolvedValueOnce(reply('', 429));
    await expect(tracker(limited).track({ number })).rejects.toMatchObject({ kind: 'rate_limited' });
    const down = vi.fn<typeof fetch>().mockResolvedValueOnce(reply('<html><body>Bad Gateway</body></html>', 502));
    await expect(tracker(down).track({ number })).rejects.toMatchObject({ kind: 'transport' });
  });
});
