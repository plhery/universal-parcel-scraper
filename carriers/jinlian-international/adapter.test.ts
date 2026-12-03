import { describe, expect, it, vi } from 'vitest';
import { carrierIdFromName } from '../../core/catalog/hints.js';
import { detectCarrierMatch } from '../../core/detection/index.js';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { adapter, JinlianTracker, LOOKUP, normalizeJinlianNumber, parseJinlianReply } from './adapter.js';

// A made-up number, and the lookup's answer for a number the firm holds nothing under, as it gave it.
const UNKNOWN = 'TEST0000000001';
const NOT_FOUND = '{"code":0,"message":"success","data":[]}';
// Synthetic replies in the shape the tracking page reads: a waybill's row and its trajectory.
const step = (time: string, location: string, content: string, orderStatus: string, id: number) => ({ id, time, location, content, orderStatus });
const row = (fields: Record<string, unknown> = {}) => ({ id: 1, serviceOrderNumber: UNKNOWN, customerOrderNumber: 'PO-77',
  ChannelTransferMainOrder: '', containerShip: [], destinationCountryInfo: { countryCode: 'US' }, destinationCountryName: '美国',
  latestTrajectoryStatus: 'NT', orderStatus: 'IN_TRANSIT', trajectory: [
    step('2026-11-02 10:15:00', '深圳', '货物已入仓', 'ALREADY_WAREHOUSED', 1),
    step('2026-11-05 18:00:00', '盐田港', '已离港', 'ALREADY_DEPARTED_PORT', 2),
    step('2026-11-20 08:30:00', 'Los Angeles', 'Arrived at port', 'ALREADY_ARRIVED_PORT', 3),
    step('', '', '', 'ALREADY_SIGNED', 4),
  ], ...fields });
const reply = (rows: unknown[]) => JSON.stringify({ code: 0, message: 'success', data: rows });
const response = (body: string, init: ResponseInit = {}) => new Response(body, { status: 200, headers: { 'Content-Type': 'application/json' }, ...init });
const environment = (fetcher: typeof fetch) => ({ fetcher, recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });

describe('Jinlian International Logistics', () => {
  it('takes the firm’s names and claims no shape', () => {
    for (const name of ['Jinlian International Logistics', '锦联国际物流', 'JLFBA']) expect(carrierIdFromName(name), name).toBe('jinlian-international');
    expect(detectCarrierMatch(UNKNOWN).candidates ?? []).not.toContain('jinlian-international');
  });

  it('asks the lookup as its tracking page does, and reads an empty list as not found', async () => {
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async () => response(NOT_FOUND));
    await expect(adapter(environment(fetcher)).track({ number: ` ${UNKNOWN.toLowerCase()} ` })).rejects.toMatchObject({ kind: 'not_found' });
    expect(String(fetcher.mock.calls[0]![0])).toBe(LOOKUP);
    expect(fetcher.mock.calls[0]![1]).toMatchObject({ method: 'POST', body: `{"serviceOrderNumbers":["${UNKNOWN}"]}`, redirect: 'manual',
      signal: expect.any(AbortSignal), headers: { 'Content-Type': 'application/json', Referer: `https://www.jlfba.com/track?orderNum=${UNKNOWN}` } });
    expect(fetcher).toHaveBeenCalledTimes(1);
    await expect(adapter(environment(fetcher)).recognize!(UNKNOWN)).resolves.toEqual({ known: false });
  });

  it('reads the waybill’s rows newest first as wall clocks, staged by their milestone codes, and its status code', async () => {
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async () => response(reply([row({ serviceOrderNumber: 'OTHER123', customerOrderNumber: '' }), row()])));
    const result = await new JinlianTracker({ fetcher }).fetch(UNKNOWN, { budgetMs: 5000 });
    expect(result).toMatchObject({ status: 'in_transit', current_stage: 'in_transit', current_stage_source: 'carrier_map',
      last_status_text: 'Arrived at port', last_update: null, last_update_local: '2026-11-20T08:30:00', expected_delivery: null,
      destination_country: 'US' });
    expect(result.events).toEqual([
      { local_time: '2026-11-20T08:30:00', location: 'Los Angeles', description: 'Arrived at port', stage: 'in_transit', stage_source: 'carrier_map' },
      { local_time: '2026-11-05T18:00:00', location: '盐田港', description: '已离港', stage: 'in_transit', stage_source: 'carrier_map' },
      { local_time: '2026-11-02T10:15:00', location: '深圳', description: '货物已入仓', stage: 'accepted', stage_source: 'carrier_map' },
    ]);
    expect(JSON.stringify(result)).not.toContain('PO-77');
  });

  it('answers the customer’s order number, keeps a stated offset, and stages by the newest row when the status is unknown', () => {
    const result = parseJinlianReply(reply([row({ latestTrajectoryStatus: '', orderStatus: '', trajectory: [
      step('2026-11-28T09:00:00+08:00', '深圳', '已签收', 'ALREADY_SIGNED', 1),
      step('2026-11-27 09:00', '', 'Out for delivery', '', 2),
    ] })]), 'po-77');
    expect(result).toMatchObject({ status: 'delivered', current_stage: 'delivered', last_update: '2026-11-28T09:00:00+08:00' });
    expect(result.events![1]).toMatchObject({ local_time: '2026-11-27T09:00:00', stage: 'out_for_delivery' });
    expect(parseJinlianReply(reply([row({ latestTrajectoryStatus: 'CC', trajectory: [] })]), UNKNOWN))
      .toMatchObject({ status: 'delivered', last_status_text: '派送妥投', summary_only: true, events: [] });
    expect(() => parseJinlianReply(reply([row({ latestTrajectoryStatus: '', orderStatus: '', trajectory: [] })]), UNKNOWN))
      .toThrow(expect.objectContaining({ name: 'NoHistoryError', reason: 'listed' }));
  });

  it('never reads another error, another number, a malformed reply or a block page as not found', () => {
    const read = (body: string) => () => parseJinlianReply(body, UNKNOWN);
    expect(read('{"code":500,"message":"error","data":[]}')).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    expect(read(reply([row({ serviceOrderNumber: 'OTHER123', customerOrderNumber: '' })]))).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    expect(read('{"code":0}')).toThrow(expect.objectContaining({ kind: 'schema' }));
    expect(read(reply([row({ trajectory: [step('2026-02-30 10:00:00', '', 'x', '', 1)] })]))).toThrow(expect.objectContaining({ kind: 'schema' }));
    expect(read(reply([row({ trajectory: [step('yesterday', '', 'x', '', 1)] })]))).toThrow(expect.objectContaining({ kind: 'schema' }));
    expect(read('<html><title>Just a moment...</title></html>')).toThrow(expect.objectContaining({ kind: 'challenge' }));
    expect(read('<html>error</html>')).toThrow(expect.objectContaining({ kind: 'schema' }));
  });

  it('reads a rate limit as such, and any other status but 200 as the tracker being unavailable', async () => {
    const limited = vi.fn<typeof fetch>().mockImplementation(async () => response('', { status: 429, headers: { 'Retry-After': '30' } }));
    await expect(new JinlianTracker({ fetcher: limited }).fetch(UNKNOWN, { budgetMs: 5000 })).rejects.toMatchObject({ kind: 'rate_limited' });
    const refused = vi.fn<typeof fetch>().mockImplementation(async () => response('{"code":400}', { status: 400 }));
    await expect(new JinlianTracker({ fetcher: refused }).fetch(UNKNOWN, { budgetMs: 5000 })).rejects.toMatchObject({ kind: 'transport' });
  });

  it('sends nothing for a number the lookup cannot be asked for', async () => {
    const fetcher = vi.fn<typeof fetch>();
    for (const number of ['', '   ', 'ABC', 'ABCDEFG', `${UNKNOWN}/1`, '1'.repeat(41), `${UNKNOWN},${UNKNOWN}`]) {
      await expect(adapter(environment(fetcher)).track({ number }), number).rejects.toMatchObject({ kind: 'invalid_input' });
    }
    expect(fetcher).not.toHaveBeenCalled();
    expect(normalizeJinlianNumber('jl 123 456')).toBe('JL123456');
  });
});
