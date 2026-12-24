import { describe, expect, it, vi } from 'vitest';
import { carrierIdFromName } from '../../core/catalog/hints.js';
import { detectCarrierMatch } from '../../core/detection/index.js';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { adapter, FpsAustraliaTracker, milestoneClock, normalizeFpsAustraliaNumber, parseFpsAustraliaReply } from './adapter.js';

// A made-up reference, and the tracker's answer for one FPS does not hold, as it gave it.
const UNKNOWN = 'TEST0000000001';
const NOT_FOUND = '{"success":false,"error":{"code":"not_found","message":"We could not find a shipment for that reference. Check it or contact FPS."}}';
const milestone = (description: string, date: string, completed: boolean, location = '') => ({ description, location, date, completed });
// A synthetic found reply in the shape the tracking page's script reads: the shipment and its milestones along the route.
const found = (milestones: unknown[], shipment: Record<string, unknown> = {}) => JSON.stringify({ success: true, data: {
  shipment: { number: 'FPSJOB000001', status: 'In transit', mode: 'Sea', origin: 'Shanghai', destination: 'Melbourne',
    estimatedArrival: '2026-12-10', lastUpdated: '2026-11-20', ...shipment },
  milestones } });
const FOUND = found([
  milestone('Booking received', '2026-11-02', true, 'Shanghai'),
  milestone('Departed origin port', '2026-11-05T14:30:00', true, 'Shanghai'),
  milestone('Arrived at destination port', '20/11/2026 09:15', true, 'Melbourne'),
  milestone('Delivered', '', false, 'Melbourne'),
]);
const reply = (body: string, status = 200) => new Response(body, { status, headers: { 'Content-Type': 'application/json' } });
const environment = (fetcher: typeof fetch) => ({ fetcher, recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });

describe('FPS Australia', () => {
  it('takes the firm’s names and claims no shape', () => {
    for (const name of ['Famous Pacific Shipping Australia', 'FPS Australia']) expect(carrierIdFromName(name), name).toBe('fps-australia');
    expect(detectCarrierMatch(UNKNOWN).candidates ?? []).not.toContain('fps-australia');
  });

  it('posts the reference as its tracking page does, and reads HTTP 404 not_found as not found', async () => {
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async () => reply(NOT_FOUND, 404));
    await expect(adapter(environment(fetcher)).track({ number: ` ${UNKNOWN.toLowerCase()} ` })).rejects.toMatchObject({ kind: 'not_found' });
    expect(String(fetcher.mock.calls[0]![0])).toBe('https://track.fpsaus.com.au/api/track');
    const init = fetcher.mock.calls[0]![1]!;
    expect(init).toMatchObject({ method: 'POST', redirect: 'manual', headers: { 'Content-Type': 'application/json' } });
    expect(JSON.parse(String(init.body))).toEqual({ trackingNumber: UNKNOWN, customerEmail: '' });
    await expect(adapter(environment(fetcher)).recognize!(UNKNOWN)).resolves.toEqual({ known: false });
  });

  it('reads the completed milestones newest first, each on its own clock, and leaves the steps to come out', () => {
    const result = parseFpsAustraliaReply(FOUND, 200, UNKNOWN);
    expect(result.events!.map((event) => [event.local_time, event.location, event.description])).toEqual([
      ['2026-11-20T09:15:00', 'Melbourne', 'Arrived at destination port'],
      ['2026-11-05T14:30:00', 'Shanghai', 'Departed origin port'],
      ['2026-11-02', 'Shanghai', 'Booking received'],
    ]);
    expect(result).toMatchObject({ last_status_text: 'In transit', last_update: null, last_update_local: '2026-11-20T09:15:00',
      expected_delivery: null, unread_estimates: ['data.shipment.estimatedArrival'], unread_estimate_values: { 'data.shipment.estimatedArrival': '2026-12-10' } });
  });

  it('reads the date forms the page may print, keeping an offset as an instant', () => {
    expect(milestoneClock('2026-11-20T09:15:00+10:00')).toEqual({ time: '2026-11-20T09:15:00+10:00' });
    expect(milestoneClock('2026-11-20T00:15:00.000Z')).toEqual({ time: '2026-11-20T00:15:00Z' });
    expect(milestoneClock('20/11/2026')).toEqual({ local_time: '2026-11-20' });
    expect(milestoneClock('20 Nov 2026')).toEqual({ local_time: '2026-11-20' });
    expect(milestoneClock('Fri, 20 November 2026, 3:05 PM')).toEqual({ local_time: '2026-11-20T15:05:00' });
    const result = parseFpsAustraliaReply(found([milestone('Delivered', '2026-11-21T10:00:00+11:00', true)]), 200, UNKNOWN);
    expect(result).toMatchObject({ current_stage: 'delivered', status: 'delivered', last_update: '2026-11-21T10:00:00+11:00' });
    expect(result).not.toHaveProperty('last_update_local');
    expect(result).not.toHaveProperty('unread_estimates');
  });

  it('reads a shipment with no completed milestone as listed without history, and several shipments as inconclusive', () => {
    expect(() => parseFpsAustraliaReply(found([milestone('Booking received', '', false)]), 200, UNKNOWN))
      .toThrow(expect.objectContaining({ name: 'NoHistoryError', reason: 'listed' }));
    const several = '{"success":false,"error":{"code":"ambiguous_reference","message":"More than one record matches."}}';
    expect(() => parseFpsAustraliaReply(several, 409, UNKNOWN)).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
  });

  it('never reads a malformed, refused or challenged reply as not found', () => {
    const read = (body: string, status = 200) => () => parseFpsAustraliaReply(body, status, UNKNOWN);
    expect(read(NOT_FOUND, 200)).toThrow(expect.objectContaining({ kind: 'schema' }));
    expect(read('{"success":false,"error":{"code":"internal"}}', 404)).toThrow(expect.objectContaining({ kind: 'schema' }));
    expect(read('{"success":true,"data":{}}')).toThrow(expect.objectContaining({ kind: 'schema' }));
    expect(read(found([milestone('Departed', '2026-02-30', true)]))).toThrow(expect.objectContaining({ kind: 'schema' }));
    expect(read(found([milestone('Departed', 'next week', true)]))).toThrow(expect.objectContaining({ kind: 'schema' }));
    expect(read(found([milestone('Departed', '20/11/2026 13:05 PM', true)]))).toThrow(expect.objectContaining({ kind: 'schema' }));
    expect(read('<html><title>Just a moment...</title></html>')).toThrow(expect.objectContaining({ kind: 'challenge' }));
    expect(read('<html>error</html>')).toThrow(expect.objectContaining({ kind: 'schema' }));
  });

  it('reads other statuses as the tracker being unavailable, and sends nothing for a bad reference', async () => {
    const failing = vi.fn<typeof fetch>().mockImplementation(async () => reply('<html>Bad gateway</html>', 502));
    await expect(new FpsAustraliaTracker({ fetcher: failing }).fetch(UNKNOWN, { budgetMs: 5000 })).rejects.toMatchObject({ kind: 'transport' });
    const unused = vi.fn<typeof fetch>();
    for (const number of ['ABCD', 'ABCDEFG', 'TEST#0001', '1'.repeat(51)]) {
      await expect(adapter(environment(unused)).track({ number }), number).rejects.toMatchObject({ kind: 'invalid_input' });
    }
    expect(unused).not.toHaveBeenCalled();
    expect(normalizeFpsAustraliaNumber('msku 123456 7')).toBe('MSKU1234567');
  });
});
