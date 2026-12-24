import { describe, expect, it, vi } from 'vitest';
import { carrierIdFromName } from '../../core/catalog/hints.js';
import { detectCarrierMatch } from '../../core/detection/index.js';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { adapter, normalizeYuntorNumber, parseYuntorReply, YuntorTracker } from './adapter.js';

// A made-up number in the page's YT shape, and the lookup's answer for a number Yuntor does not hold, as it gave it.
const UNKNOWN = 'YT000000000001';
const NOT_FOUND = `{"results":[{"no":"${UNKNOWN}","state":"NOT_FOUND","stage":-1,"events":[]}],"at":"2026-12-03T20:58:13.8180056+00:00"}`;
const result = (fields: Record<string, unknown>) => JSON.stringify({ results: [{ no: UNKNOWN, ...fields }], at: '2026-12-03T20:58:13.8180056+00:00' });
// A synthetic found reply in the shape the tracking page reads: the shipment's status and its rows newest first.
const FOUND = result({ state: 'FOUND', status: 'CUSTOMS', statusText: '清关中', statusTextEn: 'Customs', latest: '南非清关中',
  latestTime: '2026-11-20T08:15:00.1234567+02:00', destination: '约翰内斯堡', po: 'PO-0000', days: 9, stage: 3, events: [
    { time: '2026-11-20T08:15:00.1234567+02:00', text: '南非清关中', textEn: 'Customs clearance in South Africa', status: 'CUSTOMS' },
    { time: '2026-11-14T22:40:00+08:00', text: '航班已起飞', textEn: 'Flight departed', status: 'DEPARTED' },
    { time: '2026-11-12T10:05:00+08:00', text: '', textEn: 'Received at the Guangzhou hub', status: 'HANDED_TO_FORWARDER' },
    { time: null, timeText: '2026-11-11 09:00', text: '已下单', status: 'ORDERED' },
  ] });
const reply = (body: string, init: ResponseInit = {}) => new Response(body, { status: 200, headers: { 'Content-Type': 'application/json' }, ...init });
const environment = (fetcher: typeof fetch) => ({ fetcher, recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });

describe('Yuntor Logistics', () => {
  it('takes the firm’s names and claims no shape', () => {
    for (const name of ['Yuntor Logistics', '芸拓国际物流']) expect(carrierIdFromName(name), name).toBe('yuntor');
    expect(detectCarrierMatch(UNKNOWN).candidates ?? []).not.toContain('yuntor');
  });

  it('asks the lookup as its tracking page does, and reads NOT_FOUND as not found', async () => {
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async () => reply(NOT_FOUND));
    await expect(adapter(environment(fetcher)).track({ number: ` ${UNKNOWN.toLowerCase()} ` })).rejects.toMatchObject({ kind: 'not_found' });
    expect(String(fetcher.mock.calls[0]![0])).toBe('https://track.yuntuoex.cn/api/track');
    expect(fetcher.mock.calls[0]![1]).toMatchObject({ method: 'POST', body: `{"numbers":["${UNKNOWN}"]}`, redirect: 'manual',
      headers: { 'Content-Type': 'application/json' } });
    await expect(adapter(environment(fetcher)).recognize!(UNKNOWN)).resolves.toEqual({ known: false });
  });

  it('reads the rows newest first with their stated offsets, and stages the shipment by its status code', () => {
    const parsed = parseYuntorReply(FOUND, UNKNOWN);
    expect(parsed).toMatchObject({ status: 'in_transit', current_stage: 'customs', current_stage_source: 'carrier_map',
      last_status_text: '南非清关中', last_update: '2026-11-20T08:15:00.123+02:00', expected_delivery: null, receiver_address: '约翰内斯堡' });
    expect(parsed).not.toHaveProperty('destination_country');
    expect(parsed.events!.map((event) => [event.time ?? event.local_time, event.description, event.stage])).toEqual([
      ['2026-11-20T08:15:00.123+02:00', '南非清关中', 'customs'],
      ['2026-11-14T22:40:00+08:00', '航班已起飞', 'in_transit'],
      ['2026-11-12T10:05:00+08:00', 'Received at the Guangzhou hub', 'accepted'],
      ['2026-11-11T09:00:00', '已下单', 'registered'],
    ]);
    expect(JSON.stringify(parsed)).not.toContain('PO-0000');
  });

  it('keeps a destination that is a country as the country, and does without one', () => {
    const to = (destination: unknown) => parseYuntorReply(result({ state: 'FOUND', destination, events: [{ time: null, timeText: '2026-11-11 09:00', text: '已下单', status: 'ORDERED' }] }), UNKNOWN);
    expect(to('南非')).toMatchObject({ destination_country: 'ZA' });
    expect(to('南非')).not.toHaveProperty('receiver_address');
    for (const value of [null, '', 7, {}]) for (const field of ['destination_country', 'receiver_address']) expect(to(value)).not.toHaveProperty(field);
  });

  it('never reads a busy lookup, a refused number or a malformed reply as not found', async () => {
    const read = (body: string) => () => parseYuntorReply(body, UNKNOWN);
    expect(read(result({ state: 'BUSY' }))).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    expect(read(result({ state: 'FORMAT' }))).toThrow(expect.objectContaining({ kind: 'invalid_input' }));
    expect(read(result({ state: 'FOUND', events: [] }))).toThrow(expect.objectContaining({ name: 'NoHistoryError' }));
    expect(read(result({ state: 'FOUND', events: [{ time: 'yesterday', text: 'x' }] }))).toThrow(expect.objectContaining({ kind: 'schema' }));
    expect(read(result({ state: 'ODD' }))).toThrow(expect.objectContaining({ kind: 'schema' }));
    expect(read(NOT_FOUND.replace(UNKNOWN, 'YT000000000002'))).toThrow(expect.objectContaining({ kind: 'schema' }));
    expect(read('<html><title>Just a moment...</title></html>')).toThrow(expect.objectContaining({ kind: 'challenge' }));
    const limited = vi.fn<typeof fetch>().mockImplementation(async () => reply('{"message":"查询太频繁了"}', { status: 429 }));
    await expect(new YuntorTracker({ fetcher: limited }).fetch(UNKNOWN, { budgetMs: 5000 })).rejects.toMatchObject({ kind: 'rate_limited' });
    const failing = vi.fn<typeof fetch>().mockImplementation(async () => reply('<html>Bad Gateway</html>', { status: 502 }));
    await expect(new YuntorTracker({ fetcher: failing }).fetch(UNKNOWN, { budgetMs: 5000 })).rejects.toMatchObject({ kind: 'transport' });
  });

  it('sends nothing for a number outside the page’s rule', async () => {
    const fetcher = vi.fn<typeof fetch>();
    for (const number of ['', 'YT12345', 'YT0000000000011', 'YT00000000000I0000', 'BUF123', 'TEST0000000001']) {
      await expect(adapter(environment(fetcher)).track({ number }), number).rejects.toMatchObject({ kind: 'invalid_input' });
    }
    expect(fetcher).not.toHaveBeenCalled();
    expect(normalizeYuntorNumber('ｂｕｆ 1234 5678')).toBe('BUF12345678');
  });
});
