import { describe, expect, it, vi } from 'vitest';
import { carrierIdFromName } from '../../core/catalog/hints.js';
import { detectCarrierMatch } from '../../core/detection/index.js';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { adapter, normalizeWfExpressNumber, parseWfExpressReply, WfExpressTracker } from './adapter.js';

// A made-up number, and the API's answer for a number it holds nothing under, as it gave it.
const UNKNOWN = 'TEST0000000001';
const NOT_FOUND = '[]';
const row = (AcceptTime: string, AcceptStation: string, Location = '') => ({ AcceptTime, AcceptStation, Location });
const answer = (item: Record<string, unknown>) => JSON.stringify([{ LogisticCode: UNKNOWN, ...item }]);
// A synthetic found reply in the shape the tracking page reads: a waybill with its status, last-mile carrier and
// number, and rows oldest first.
const FOUND = answer({ status: 'delivered', deliveryCompany: 'UPS', deliveryNumber: '1Z0000000000000001', Traces: [
  row('2026-11-17 17:30:12', '青田仓已收货', '青田'),
  row('2026/11/18 9:05', 'Departed from origin airport'),
  row('2026-11-20 08:15:00', 'Delivered, front door', 'LOS ANGELES'),
] });
const reply = (body: string, init: ResponseInit = {}) => new Response(body, { status: 200, headers: { 'Content-Type': 'application/json' }, ...init });
const environment = (fetcher: typeof fetch) => ({ fetcher, recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });

describe('WF', () => {
  it('takes the firm’s names and claims no shape', () => {
    for (const name of ['务沣国际', 'WF Express']) expect(carrierIdFromName(name), name).toBe('wf-express');
    expect(detectCarrierMatch(UNKNOWN).candidates ?? []).not.toContain('wf-express');
  });

  it('asks the API as its tracking page does, and reads an empty list as not found', async () => {
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async () => reply(NOT_FOUND));
    await expect(adapter(environment(fetcher)).track({ number: ` ${UNKNOWN.toLowerCase()} ` })).rejects.toMatchObject({ kind: 'not_found' });
    expect(String(fetcher.mock.calls[0]![0])).toBe('https://api.i-ship.cn/api/v1/tracks/infos');
    expect(fetcher.mock.calls[0]![1]).toMatchObject({ method: 'POST', body: `{"logistic_code":"${UNKNOWN}","shipper_code":"WF"}`,
      redirect: 'manual', signal: expect.any(AbortSignal),
      headers: { 'Content-Type': 'application/json', Referer: `https://www.wf-express.com.cn/cn/tracking/?no=${UNKNOWN}` } });
    await expect(adapter(environment(fetcher)).recognize!(UNKNOWN)).resolves.toEqual({ known: false });
  });

  it('reads the rows newest first with their places, and the last-mile carrier and number', () => {
    const result = parseWfExpressReply(FOUND, UNKNOWN);
    expect(result).toMatchObject({ status: 'delivered', current_stage: 'delivered', last_status_text: 'Delivered, front door',
      last_update: null, last_update_local: '2026-11-20T08:15:00', expected_delivery: null,
      delivery_carrier: 'ups', delivery_tracking_number: '1Z0000000000000001' });
    expect(result.events!.map((event) => [event.local_time, event.description, event.location])).toEqual([
      ['2026-11-20T08:15:00', 'Delivered, front door', 'LOS ANGELES'],
      ['2026-11-18T09:05:00', 'Departed from origin airport', undefined],
      ['2026-11-17T17:30:12', '青田仓已收货', '青田'],
    ]);
    for (const event of result.events!) expect(event).not.toHaveProperty('time');
  });

  it('stages the parcel by the waybill’s own status only when no row does, and drops repeats', () => {
    const rows = [row('2026-11-20 08:00', 'Package information'), row('2026-11-20 08:00', 'Package information')];
    const delivering = parseWfExpressReply(answer({ status: 'delivering', deliveryCompany: 'Unknown Post', Traces: rows }), UNKNOWN);
    expect(delivering.events).toHaveLength(1);
    expect(delivering).toMatchObject({ current_stage: 'out_for_delivery', current_stage_source: 'carrier_map' });
    expect(delivering).not.toHaveProperty('delivery_carrier');
    expect(delivering).not.toHaveProperty('delivery_tracking_number');
    expect(parseWfExpressReply(answer({ status: 'investigating', Traces: rows }), UNKNOWN)).not.toHaveProperty('current_stage');
    const byPartner = parseWfExpressReply(JSON.stringify([{ LogisticCode: 'WF0000001', deliveryNumber: UNKNOWN, Traces: rows }]), UNKNOWN);
    expect(byPartner).not.toHaveProperty('delivery_tracking_number');
  });

  it('reads a waybill with no row as listed without a history', () => {
    for (const item of [{ status: 'processing' }, { Traces: [] }, { Traces: [row('2026-11-20 08:00', ' ')] }]) {
      expect(() => parseWfExpressReply(answer(item), UNKNOWN)).toThrow(expect.objectContaining({ name: 'NoHistoryError', reason: 'listed' }));
    }
  });

  it('never reads another number’s waybill or a malformed reply as not found', () => {
    const read = (body: string) => () => parseWfExpressReply(body, UNKNOWN);
    expect(read('[{"LogisticCode":"TEST0000000002","Traces":[]}]')).toThrow(expect.objectContaining({ kind: 'schema' }));
    expect(read('{"shipper_code":["这个字段是必填项。"]}')).toThrow(expect.objectContaining({ kind: 'schema' }));
    expect(read('["x"]')).toThrow(expect.objectContaining({ kind: 'schema' }));
    expect(read(answer({ Traces: 'x' }))).toThrow(expect.objectContaining({ kind: 'schema' }));
    expect(read(answer({ Traces: ['x'] }))).toThrow(expect.objectContaining({ kind: 'schema' }));
    expect(read(answer({ Traces: [row('2026-11-20', 'x')] }))).toThrow(expect.objectContaining({ kind: 'schema' }));
    expect(read(answer({ Traces: [row('2026-02-30 08:15', 'x')] }))).toThrow(expect.objectContaining({ kind: 'schema' }));
    expect(read('<html><title>Just a moment...</title></html>')).toThrow(expect.objectContaining({ kind: 'challenge' }));
    expect(read('<html>error</html>')).toThrow(expect.objectContaining({ kind: 'schema' }));
  });

  it('reads any status but 200 as the tracker being unavailable', async () => {
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async () => reply('{"detail":"Not found."}', { status: 404 }));
    await expect(new WfExpressTracker({ fetcher }).fetch(UNKNOWN, { budgetMs: 5000 })).rejects.toMatchObject({ kind: 'transport' });
  });

  it('sends nothing for a number the lookup cannot be asked for', async () => {
    const fetcher = vi.fn<typeof fetch>();
    for (const number of ['', '   ', 'TEST', `${UNKNOWN},${UNKNOWN}`, '1'.repeat(41), 'ABCDEFG', `${UNKNOWN}"`]) {
      await expect(adapter(environment(fetcher)).track({ number }), number).rejects.toMatchObject({ kind: 'invalid_input' });
    }
    expect(fetcher).not.toHaveBeenCalled();
    expect(normalizeWfExpressNumber('wf 123 456 789')).toBe('WF123456789');
  });
});
