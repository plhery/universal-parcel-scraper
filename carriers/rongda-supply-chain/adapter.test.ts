import { describe, expect, it, vi } from 'vitest';
import { carrierIdFromName } from '../../core/catalog/hints.js';
import { detectCarrierMatch } from '../../core/detection/index.js';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { adapter, normalizeRongdaNumber, parseRongdaReply, RongdaTracker } from './adapter.js';

// A made-up number, and the lookup's answer for a number the firm holds nothing under, as it gave it.
const UNKNOWN = 'TEST0000000001';
const NOT_FOUND = '{"status":0,"info":"找不到运单：TEST0000000001","time":1796239188,"data":[],"cost_time":0.089802}';
const trace = (time: number | string, info: string, location = '') => ({ time, info, location });
const answer = (shipment: Record<string, unknown>) => JSON.stringify({ status: 1, info: 'ok', time: 1796239188,
  data: { shipment: { shipment_id: UNKNOWN, ...shipment } }, cost_time: 0.1 });
// A synthetic found reply in the shape the tracking page reads: a shipment with its status, onward carrier and number,
// and traces in Unix seconds.
const FOUND = answer({ status: 'delivered ', carrier_code: 'UPS', tracking_number: '1Z0000000000000001', traces: [
  trace(1795795200, 'Arrived at Yiwu warehouse', 'YIWU'),
  trace(1796227200, 'Delivered, front door', 'LONDON'),
  trace('1795968000', 'Departed from origin airport', 'HANGZHOU'),
] });
const reply = (body: string, init: ResponseInit = {}) => new Response(body, { status: 200, headers: { 'Content-Type': 'text/html; charset=UTF-8' }, ...init });
const environment = (fetcher: typeof fetch) => ({ fetcher, recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });

describe('Rongda Supply Chain', () => {
  it('takes the firm’s names and claims no shape', () => {
    for (const name of ['荣达供应链', '荣达（义乌）供应链管理有限公司', 'Rongda Supply Chain']) expect(carrierIdFromName(name), name).toBe('rongda-supply-chain');
    expect(detectCarrierMatch(UNKNOWN).candidates ?? []).not.toContain('rongda-supply-chain');
  });

  it('asks the lookup as its tracking page does, and reads 找不到运单 as not found', async () => {
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async () => reply(NOT_FOUND));
    await expect(adapter(environment(fetcher)).track({ number: ` ${UNKNOWN.toLowerCase()} ` })).rejects.toMatchObject({ kind: 'not_found' });
    expect(String(fetcher.mock.calls[0]![0])).toBe(`https://www.rongdasupply.com.cn/do-query.php?id=${UNKNOWN}`);
    expect(fetcher.mock.calls[0]![1]).toMatchObject({ redirect: 'manual', signal: expect.any(AbortSignal),
      headers: { Referer: 'https://www.rongdasupply.com.cn/query.html' } });
    await expect(adapter(environment(fetcher)).recognize!(UNKNOWN)).resolves.toEqual({ known: false });
  });

  it('reads the traces newest first as instants, with the onward carrier and number', () => {
    const result = parseRongdaReply(FOUND, UNKNOWN);
    expect(result).toMatchObject({ status: 'delivered', current_stage: 'delivered', last_status_text: 'Delivered, front door',
      last_update: '2026-12-02T16:00:00.000Z', expected_delivery: null, delivery_carrier: 'ups', delivery_tracking_number: '1Z0000000000000001' });
    expect(result.events!.map((event) => [event.time, event.description, event.location])).toEqual([
      ['2026-12-02T16:00:00.000Z', 'Delivered, front door', 'LONDON'],
      ['2026-11-29T16:00:00.000Z', 'Departed from origin airport', 'HANGZHOU'],
      ['2026-11-27T16:00:00.000Z', 'Arrived at Yiwu warehouse', 'YIWU'],
    ]);
  });

  it('finds the shipment by its onward number, drops repeats, and stages by its status when no trace does', () => {
    const traces = [trace(1795795200, 'Package information'), trace(1795795200, 'Package information')];
    const result = parseRongdaReply(answer({ shipment_id: 'RD0000001', tracking_number: UNKNOWN, status: 'picked', traces }), UNKNOWN);
    expect(result.events).toHaveLength(1);
    expect(result).toMatchObject({ current_stage: 'accepted', current_stage_source: 'carrier_map' });
    expect(result).not.toHaveProperty('delivery_tracking_number');
    expect(result).not.toHaveProperty('delivery_carrier');
    expect(parseRongdaReply(answer({ status: 'unknown', traces }), UNKNOWN)).not.toHaveProperty('current_stage');
  });

  it('reads a shipment with no trace yet as listed without a history', () => {
    for (const shipment of [{ status: 'ready' }, { traces: [] }, { traces: [trace(1795795200, ' ')] }]) {
      expect(() => parseRongdaReply(answer(shipment), UNKNOWN)).toThrow(expect.objectContaining({ name: 'NoHistoryError', reason: 'listed' }));
    }
  });

  it('never reads another refusal, another number’s shipment or a malformed reply as not found', () => {
    const read = (body: string) => () => parseRongdaReply(body, UNKNOWN);
    expect(read('{"status":0,"info":"系统繁忙","data":[]}')).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    expect(read(answer({ shipment_id: 'TEST0000000002' }))).toThrow(expect.objectContaining({ kind: 'schema' }));
    expect(read('{"status":1,"data":[]}')).toThrow(expect.objectContaining({ kind: 'schema' }));
    expect(read('{"info":"x"}')).toThrow(expect.objectContaining({ kind: 'schema' }));
    expect(read(answer({ traces: 'x' }))).toThrow(expect.objectContaining({ kind: 'schema' }));
    expect(read(answer({ traces: ['x'] }))).toThrow(expect.objectContaining({ kind: 'schema' }));
    expect(read(answer({ traces: [trace('2026-11-20', 'x')] }))).toThrow(expect.objectContaining({ kind: 'schema' }));
    expect(read(answer({ traces: [trace(1795795200000, 'x')] }))).toThrow(expect.objectContaining({ kind: 'schema' }));
    expect(read('<html><title>Just a moment...</title></html>')).toThrow(expect.objectContaining({ kind: 'challenge' }));
    expect(read('<html>error</html>')).toThrow(expect.objectContaining({ kind: 'schema' }));
  });

  it('reads any status but 200 as the tracker being unavailable', async () => {
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async () => reply('<html>Not Found</html>', { status: 404 }));
    await expect(new RongdaTracker({ fetcher }).fetch(UNKNOWN, { budgetMs: 5000 })).rejects.toMatchObject({ kind: 'transport' });
  });

  it('sends nothing for a number the lookup cannot be asked for', async () => {
    const fetcher = vi.fn<typeof fetch>();
    for (const number of ['', '   ', 'TEST', `${UNKNOWN},${UNKNOWN}`, '1'.repeat(41), 'ABCDEFG', `${UNKNOWN}&id=x`]) {
      await expect(adapter(environment(fetcher)).track({ number }), number).rejects.toMatchObject({ kind: 'invalid_input' });
    }
    expect(fetcher).not.toHaveBeenCalled();
    expect(normalizeRongdaNumber('rd 123 456')).toBe('RD123456');
  });
});
