import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { carrierIdFromName } from '../../core/catalog/hints.js';
import { detectCarrierMatch, parseTrackingInput } from '../../core/detection/index.js';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { adapter, HkaTracker, normalizeHkaNumber, parseHkaReply } from './adapter.js';

// A made-up number; the tracker's answer for it, and a synthetic order in the layout the page's script reads.
const UNKNOWN = 'TEST0000000001';
const fixture = (name: string) => readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8');
const NOT_FOUND = fixture('not-found.json');
const FOUND = JSON.parse(fixture('found-synthetic.json')) as Record<string, unknown>;
const order = (extra: Record<string, unknown> = {}) => JSON.stringify({ ...FOUND, ...extra });
const reply = (body: string, init: ResponseInit = {}) => new Response(body, { status: 200, headers: { 'Content-Type': 'application/json' }, ...init });
const environment = (fetcher: typeof fetch) => ({ fetcher, recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });

describe('HKA Express', () => {
  it('takes the firm’s names, claims no shape and reads the number out of a link to its tracking page', () => {
    for (const name of ['HKA Express', '海卡空通', '上海海卡空通供应链管理有限公司']) expect(carrierIdFromName(name), name).toBe('hka-express');
    expect(detectCarrierMatch(UNKNOWN).candidates ?? []).not.toContain('hka-express');
    expect(parseTrackingInput(`https://hkaexpress.com/trajectoryQuery.html?logisticsNo=${UNKNOWN}`))
      .toMatchObject({ trackingNumber: UNKNOWN, carrier: 'hka-express' });
  });

  it('posts the number as the page does and reads 订单不存在 as not found', async () => {
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async () => reply(NOT_FOUND));
    await expect(adapter(environment(fetcher)).track({ number: ` ${UNKNOWN.toLowerCase()} ` })).rejects.toMatchObject({ kind: 'not_found' });
    expect(String(fetcher.mock.calls[0]![0])).toBe('https://mapi.hkaexpress.com/dtms-core/tracking/officialWebsite');
    const init = fetcher.mock.calls[0]![1]!;
    expect(init).toMatchObject({ method: 'POST', redirect: 'manual', headers: { 'Content-Type': 'application/json' } });
    expect(JSON.parse(init.body as string)).toEqual({ logisticsNo: UNKNOWN, lan: 'cn' });
    await expect(adapter(environment(fetcher)).recognize!(UNKNOWN)).resolves.toEqual({ known: false });
  });

  it('reads the rows newest first on their wall clocks, staged by the shared wording rules', async () => {
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async () => reply(order()));
    const result = await adapter(environment(fetcher)).track({ number: UNKNOWN });
    expect(result.events!.map((event) => [event.local_time, event.description, event.location, event.stage])).toEqual([
      ['2026-11-23T14:12:00', 'Delivered', 'Los Angeles', 'delivered'],
      ['2026-11-21T06:40:00', 'Arrived at destination airport', 'Los Angeles', 'in_transit'],
      ['2026-11-19T21:05:00', 'Departed from origin facility', 'Shenzhen', 'in_transit'],
      ['2026-11-18T09:30:00', 'Shipment information received', 'Shenzhen', 'registered'],
    ]);
    expect(result).toMatchObject({ status: 'delivered', current_stage: 'delivered', last_update: null,
      last_update_local: '2026-11-23T14:12:00', destination_country: 'US' });
  });

  it('keeps an instant the reply writes with an offset', () => {
    const result = parseHkaReply(order({ trackingEventList: [{ date: '2026-11-23T03:00:00+08:00', details: 'Delivered' }] }), UNKNOWN);
    expect(result).toMatchObject({ status: 'delivered', last_update: '2026-11-22T19:00:00.000Z' });
  });

  it('reads only the order named by the number, and an order without rows as no history', () => {
    const other = { trackingNbr: 'TEST0000000002', Destination: 'US' };
    expect(() => parseHkaReply(order({ Response_Info: other }), UNKNOWN)).toThrow(expect.objectContaining({ kind: 'schema' }));
    expect(() => parseHkaReply(order({ trackingEventList: [] }), UNKNOWN)).toThrow(expect.objectContaining({ name: 'NoHistoryError' }));
  });

  it('never reads a refusal, a malformed or challenged reply as not found', () => {
    const read = (body: string) => () => parseHkaReply(body, UNKNOWN);
    expect(read('{"ReturnValue":-5555,"cMess":"运单号必填"}')).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    expect(read('{"ReturnValue":0,"cMess":"系统繁忙"}')).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    expect(read('{"cMess":"订单不存在"}')).toThrow(expect.objectContaining({ kind: 'schema' }));
    expect(read(order({ trackingEventList: [{ date: 'yesterday', details: 'Delivered' }] }))).toThrow(expect.objectContaining({ kind: 'schema' }));
    expect(read(order({ trackingEventList: [{ date: '2026-02-30 10:00:00', details: 'Delivered' }] }))).toThrow(expect.objectContaining({ kind: 'schema' }));
    expect(read('<html><title>Just a moment...</title></html>')).toThrow(expect.objectContaining({ kind: 'challenge' }));
    expect(read('<html><h1>502 Bad Gateway</h1></html>')).toThrow(expect.objectContaining({ kind: 'schema' }));
  });

  it('reads any status but 200 as the lookup being unavailable, and sends nothing for a bad number', async () => {
    const failing = vi.fn<typeof fetch>().mockImplementation(async () => reply('Bad Gateway', { status: 502 }));
    await expect(new HkaTracker({ fetcher: failing }).fetch(UNKNOWN, { budgetMs: 5000 })).rejects.toMatchObject({ kind: 'transport' });
    const unused = vi.fn<typeof fetch>();
    for (const number of ['T1', 'TEST/0001', 'ABCDEFG', '1'.repeat(41)]) {
      await expect(adapter(environment(unused)).track({ number }), number).rejects.toMatchObject({ kind: 'invalid_input' });
    }
    expect(unused).not.toHaveBeenCalled();
    expect(normalizeHkaNumber('hka-123 456')).toBe('HKA-123456');
  });
});
