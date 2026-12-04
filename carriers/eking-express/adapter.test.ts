import { describe, expect, it, vi } from 'vitest';
import { carrierIdFromName } from '../../core/catalog/hints.js';
import { detectCarrierMatch } from '../../core/detection/index.js';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { adapter, EkingExpressTracker, normalizeEkingExpressNumber, parseEkingExpressReply } from './adapter.js';

// A made-up number, and the tracker's answer for a number it does not hold, as it gave it.
const UNKNOWN = 'TEST0000000001';
const NOT_FOUND = `{"shipments":{"${UNKNOWN}":null}}`;
const row = (key: string, iso: string, extra: Record<string, unknown> = {}) => ({ key, iso, detail: '', publicNote: '', photos: [], ...extra });
// A synthetic found reply in the shape the tracking page's script reads: rows newest first.
const shipment = (extra: Record<string, unknown> = {}) => JSON.stringify({ shipments: { [UNKNOWN]: {
  status: 'delivering', stage: 3, threeLetterCode: 'WEH', destinationCityCode: 'ICN',
  events: [
    row('delivering', '2026-11-21T09:30:00', { source: 'mobile', publicNote: '오후 배송 예정' }),
    row('customsDone', '2026-11-20T16:05:00', { source: 'customs', detail: '수입신고 수리후 반출' }),
    row('customsReceived', '2026-11-20T08:00:00', { source: 'customs', detail: '통관목록접수' }),
    row('arrived', '2026-11-20T13:10:00+09:00'),
    row('departed', '2026-11-19T22:40:00'),
    row('registered', '2026-11-19T10:00:00', { timeZone: 'Asia/Shanghai' }),
  ], ...extra } } });
const reply = (body: string, init: ResponseInit = {}) => new Response(body, { status: 200, headers: { 'Content-Type': 'application/json' }, ...init });
const environment = (fetcher: typeof fetch) => ({ fetcher, recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });

describe('EKING Express', () => {
  it('takes the firm’s name and claims no shape', () => {
    expect(carrierIdFromName('EKING EXPRESS')).toBe('eking-express');
    expect(detectCarrierMatch(UNKNOWN).candidates ?? []).not.toContain('eking-express');
  });

  it('asks the lookup the tracking page asks and reads null under the number as not found', async () => {
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async () => reply(NOT_FOUND));
    await expect(adapter(environment(fetcher)).track({ number: ` ${UNKNOWN.toLowerCase()} ` })).rejects.toMatchObject({ kind: 'not_found' });
    expect(String(fetcher.mock.calls[0]![0])).toBe(`https://track.ekingex.com/api.php?numbers=${UNKNOWN}`);
    expect(fetcher.mock.calls[0]![1]).toMatchObject({ method: 'GET', redirect: 'manual' });
    await expect(adapter(environment(fetcher)).recognize!(UNKNOWN)).resolves.toEqual({ known: false });
  });

  it('reads the rows newest first, each in the zone the page writes it in, staged by key', () => {
    const result = parseEkingExpressReply(shipment(), UNKNOWN);
    expect(result.events!.map((event) => [event.time, event.provider_code, event.stage, event.description])).toEqual([
      ['2026-11-21T09:30:00+09:00', 'delivering', 'out_for_delivery', 'Out for delivery - 오후 배송 예정'],
      ['2026-11-20T16:05:00+09:00', 'customsDone', 'in_transit', 'Customs cleared - 수입신고 수리후 반출'],
      ['2026-11-20T13:10:00+09:00', 'arrived', 'in_transit', 'Arrived in destination country'],
      ['2026-11-20T08:00:00+09:00', 'customsReceived', 'customs', 'Customs data received - 통관목록접수'],
      ['2026-11-19T22:40:00+08:00', 'departed', 'in_transit', 'Flight departed'],
      ['2026-11-19T10:00:00+08:00', 'registered', 'registered', 'Registered / Accepted'],
    ]);
    expect(result).toMatchObject({ status: 'out_for_delivery', current_stage: 'out_for_delivery', current_stage_source: 'carrier_map',
      last_status_text: 'Out for delivery', last_update: '2026-11-21T09:30:00+09:00', expected_delivery: null });
    expect(result).not.toHaveProperty('last_update_local');
  });

  it('reads the status keys the banner shows, a new customs key as customs, and a waybill without rows as listed', () => {
    expect(parseEkingExpressReply(shipment({ status: 'selfPickup' }), UNKNOWN)).toMatchObject({ status: 'delivered', current_stage: 'delivered' });
    expect(parseEkingExpressReply(shipment({ status: 'forwarded' }), UNKNOWN)).toMatchObject({ status: 'in_transit', last_status_text: 'Forwarded to courier' });
    const customs = parseEkingExpressReply(shipment({ status: '', events: [row('customsHold', '2026-11-20T08:00:00', { source: 'customs' })] }), UNKNOWN);
    expect(customs).toMatchObject({ current_stage: 'customs', last_status_text: 'Customs update' });
    expect(() => parseEkingExpressReply(shipment({ events: [] }), UNKNOWN)).toThrow(expect.objectContaining({ name: 'NoHistoryError' }));
  });

  it('never reads a reply without the number, a malformed or challenged reply as not found', () => {
    const read = (body: string) => () => parseEkingExpressReply(body, UNKNOWN);
    expect(read('{"shipments":{"TEST0000000002":null}}')).toThrow(expect.objectContaining({ kind: 'schema' }));
    expect(read('{"shipments":{}}')).toThrow(expect.objectContaining({ kind: 'schema' }));
    expect(read('{"error":"lookup failed"}')).toThrow(expect.objectContaining({ kind: 'schema' }));
    expect(read(shipment({ events: 'none' }))).toThrow(expect.objectContaining({ kind: 'schema' }));
    expect(read(shipment({ events: [row('departed', 'yesterday')] }))).toThrow(expect.objectContaining({ kind: 'schema' }));
    expect(read(shipment({ events: [row('departed', '2026-02-30T10:00:00')] }))).toThrow(expect.objectContaining({ kind: 'schema' }));
    expect(read(shipment({ events: [row('departed', '2026-11-19T10:00:00', { timeZone: 'Mars/Base' })] }))).toThrow(expect.objectContaining({ kind: 'schema' }));
    expect(read('<html><title>Just a moment...</title></html>')).toThrow(expect.objectContaining({ kind: 'challenge' }));
    expect(read('<html><h1>502 Bad Gateway</h1></html>')).toThrow(expect.objectContaining({ kind: 'schema' }));
  });

  it('reads any status but 200 as the tracker being unavailable, and sends nothing for a bad number', async () => {
    const failing = vi.fn<typeof fetch>().mockImplementation(async () => reply('lookup failed', { status: 500 }));
    await expect(new EkingExpressTracker({ fetcher: failing }).fetch(UNKNOWN, { budgetMs: 5000 })).rejects.toMatchObject({ kind: 'transport' });
    const unused = vi.fn<typeof fetch>();
    for (const number of ['T1', 'TEST-0001', 'ABCDEFG', '1'.repeat(41)]) {
      await expect(adapter(environment(unused)).track({ number }), number).rejects.toMatchObject({ kind: 'invalid_input' });
    }
    expect(unused).not.toHaveBeenCalled();
    expect(normalizeEkingExpressNumber('test 0000000001')).toBe(UNKNOWN);
  });
});
