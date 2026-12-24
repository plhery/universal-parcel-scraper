import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { viewerText } from '../../testing/viewerText.js';
import { adapter, API } from './adapter.js';
import { normalizeSouthwestNumber, parseSouthwestShipment } from './parser.js';
import { statusMap } from './status.js';

const fixture = (name: string) => readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8');
const found = fixture('found.json');
const missing = fixture('not-found.json');
const reply = JSON.parse(found);
const NUMBER = '52600000011';
const UNKNOWN = '52612345675';
const withReply = (fields: Record<string, unknown>) => JSON.stringify({ ...reply, ...fields });
const lot = (fields: Record<string, unknown>) => ({ ...reply.routeInformations[0], ...fields });
const environment = (fetcher: typeof fetch) => ({ fetcher, recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });

describe('Southwest Airlines Cargo', () => {
  it("gives the details page's steps newest first, On Hand and Delivered once every lot has them, and the delivery by the waybill's status", () => {
    const result = parseSouthwestShipment(found, '526-00000011');
    expect(result.events).toEqual([
      { local_time: '2026-11-03T08:15:00', description: 'Delivered', location: 'PHX', stage: 'delivered', stage_source: 'carrier_map' },
      { local_time: '2026-11-02T17:20:00', description: 'On Hand', location: 'PHX', stage: 'ready_for_pickup', stage_source: 'carrier_map' },
      { local_time: '2026-11-02T12:05:00', description: 'Manifested', location: 'MDW', stage: 'in_transit', stage_source: 'carrier_map' },
      { local_time: '2026-11-02T10:41:00', description: 'Tendered', location: 'MDW', stage: 'accepted', stage_source: 'carrier_map' },
      { local_time: '2026-11-02T09:12:00', description: 'Booked', location: 'MDW', stage: 'registered', stage_source: 'carrier_map' },
    ]);
    expect(result).toMatchObject({ status: 'delivered', current_stage: 'delivered', current_stage_source: 'carrier_map',
      last_status_text: 'Delivered', last_update: null, last_update_local: '2026-11-03T08:15:00', expected_delivery: null });
    const serialized = JSON.stringify(result);
    for (const dropped of ['EXAMPLE ST', 'CHICAGO', 'MERCHANDISE', 'WN']) expect(serialized).not.toContain(dropped);
    expect(result).toMatchObject({ sender_name: 'EXAMPLE SHIPPER', receiver_name: 'EXAMPLE CONSIGNEE', receiver_address: '2 EXAMPLE AVE\nPHOENIX, AZ 00000',
      signed_by: 'J EXAMPLE', service_name: 'Next Flight Guaranteed', weight_kg: 24.04 });
    expect(viewerText(result)).not.toMatch(/EXAMPLE CONSIGNEE|EXAMPLE AVE|PHOENIX|J EXAMPLE/);
    expect(parseSouthwestShipment(withReply({ consigneeAddress: { ...reply.consigneeAddress, addressLine2: 'DOCK 3' } }), NUMBER))
      .toMatchObject({ receiver_address: '2 EXAMPLE AVE, DOCK 3\nPHOENIX, AZ 00000' });
    expect(parseSouthwestShipment(withReply({ routeInformations: [lot({ deliveredToCustomer: '-' })] }), NUMBER)).not.toHaveProperty('signed_by');
    // Three pieces have no one size.
    expect(result).not.toHaveProperty('dimensions_text');
    const single = parseSouthwestShipment(withReply({ lineInformations: [{ ...reply.lineInformations[0], pieces: 1 }] }), NUMBER);
    expect(single).toMatchObject({ dimensions_text: '20 × 16 × 12 in' });
  });

  it('reads ISO times by their offset, the waybill creation for a booking completed after the tender, and lots still under way', () => {
    const result = parseSouthwestShipment(withReply({
      awbNumber: 11, awbstatus: undefined, awbStatus: 'MAN',
      awbCreateDate: '2026-11-02T08:58:00-06:00', bookingCompletionDate: '2026-11-02T11:30:00-06:00',
      tenderedDate: '2026-11-02T10:41:00-06:00', manifestDate: '2026-11-02T12:05:00',
      routeInformations: [lot({ currentLotStatus: 'RCF', receivedDate: '11/02/2026 16:48 PM', deliveredDate: null }),
        lot({ currentLotStatus: 'DEP', receivedDate: null, deliveredDate: null })],
    }), NUMBER);
    // The steps keep the page's order, even where a wall clock reads earlier than an instant.
    expect(result.events!.map(({ time, local_time, description }) => [time ?? local_time, description])).toEqual([
      ['2026-11-02T12:05:00', 'Manifested'],
      ['2026-11-02T16:41:00.000Z', 'Tendered'],
      ['2026-11-02T14:58:00.000Z', 'Booked'],
    ]);
    expect(result).toMatchObject({ status: 'in_transit', current_stage: 'in_transit', last_status_text: 'Manifested' });

    const received = parseSouthwestShipment(withReply({ awbstatus: 'RCF',
      routeInformations: [lot({ currentLotStatus: 'RCF', receivedDate: '11/02/2026 12:48 AM', deliveredDate: null })] }), NUMBER);
    expect(received.events![0]).toMatchObject({ local_time: '2026-11-02T00:48:00', description: 'On Hand' });
    expect(received).toMatchObject({ current_stage: 'ready_for_pickup', last_status_text: 'On Hand' });
    expect(received).not.toHaveProperty('signed_by');
  });

  it("reads a cancelled waybill or a missing lot as an exception by the tracker's own words", () => {
    expect(parseSouthwestShipment(withReply({ awbstatus: 'CXLD', manifestDate: null, routeInformations: [] }), NUMBER))
      .toMatchObject({ status: 'exception', current_stage: 'exception', last_status_text: 'Cancelled' });
    const missingLot = parseSouthwestShipment(withReply({ awbstatus: 'MAN',
      routeInformations: [lot({ currentLotStatus: 'MSNG', receivedDate: null, deliveredDate: null })] }), NUMBER);
    expect(missingLot).toMatchObject({ current_stage: 'exception', last_status_text: 'Missing' });
    expect(missingLot.events![0]).toMatchObject({ description: 'Manifested', stage: 'in_transit' });
    // A discrepancy keeps the stage before it.
    expect(parseSouthwestShipment(withReply({ awbstatus: 'DISC' }), NUMBER)).toMatchObject({ current_stage: 'delivered', last_status_text: 'Delivered' });
    expect(statusMap.stage('DISC', 'discrepancy')).toBeUndefined();
    expect(statusMap.stage(null, 'on hand')).toBe('ready_for_pickup');
    expect(statusMap.stage('XFOH', 'transfer on hand')).toBe('in_transit');
  });

  it('reads the missing waybill message as not found, another message or waybill as inconclusive, and a waybill without dates as no history', () => {
    expect(() => parseSouthwestShipment(missing, UNKNOWN)).toThrow(expect.objectContaining({ kind: 'not_found' }));
    expect(() => parseSouthwestShipment('{"message":"Internal server error"}', UNKNOWN)).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    expect(() => parseSouthwestShipment(found, UNKNOWN)).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    const undated = withReply({ awbstatus: 'SLI', bookingCompletionDate: null, tenderedDate: null, manifestDate: null, routeInformations: null });
    expect(() => parseSouthwestShipment(undated, NUMBER)).toThrow(expect.objectContaining({ name: 'NoHistoryError' }));
  });

  it('refuses replies it cannot read', () => {
    for (const body of ['<html></html>', '[]', withReply({ awbNumber: '0000001' }), withReply({ routeInformations: {} }), withReply({ routeInformations: ['x'] }),
      withReply({ tenderedDate: '2026-11-02' }), withReply({ tenderedDate: '02/30/2026 10:41 AM' }), withReply({ tenderedDate: '11/02/2026 13:41 AM' }),
      withReply({ manifestDate: 20261102 })]) {
      expect(() => parseSouthwestShipment(body, NUMBER), body.slice(0, 60)).toThrow(expect.objectContaining({ kind: 'schema' }));
    }
    expect(() => parseSouthwestShipment('<html><title>Just a moment...</title></html>', NUMBER)).toThrow(expect.objectContaining({ kind: 'challenge' }));
  });

  it('takes the waybill with or without its prefix and refuses one whose check digit or prefix is wrong', () => {
    for (const raw of ['526-00000011', '526 0000 0011', '00000011', ' 52600000011 ']) expect(normalizeSouthwestNumber(raw), raw).toBe(NUMBER);
    for (const raw of ['52600000012', '27200000011', '5260000001', 'SWA00000011', '']) {
      expect(() => normalizeSouthwestNumber(raw), raw).toThrow(expect.objectContaining({ kind: 'invalid_input' }));
    }
  });

  it('asks for the waybill as the tracking page does, and treats other HTTP answers as no answer', async () => {
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async () => new Response(found, { status: 200 }));
    await expect(adapter(environment(fetcher)).track({ number: '526-00000011' })).resolves.toMatchObject({ status: 'delivered' });
    expect(fetcher.mock.calls.map(([url]) => String(url))).toEqual([`${API}/${NUMBER}`]);
    await expect(adapter(environment(fetcher)).recognize!(NUMBER)).resolves.toMatchObject({ known: true });

    const unknown = vi.fn<typeof fetch>().mockImplementation(async () => new Response(missing, { status: 404 }));
    const tracker = adapter(environment(unknown));
    await expect(tracker.track({ number: UNKNOWN })).rejects.toMatchObject({ kind: 'not_found' });
    await expect(tracker.recognize!(UNKNOWN)).resolves.toEqual({ known: false });
    expect(unknown).toHaveBeenCalledTimes(2);
    await expect(tracker.track({ number: '52612345676' })).rejects.toMatchObject({ kind: 'invalid_input' });

    const throttled = vi.fn<typeof fetch>().mockResolvedValue(new Response('{"message":"Too Many Requests"}', { status: 429 }));
    await expect(adapter(environment(throttled)).track({ number: NUMBER })).rejects.toMatchObject({ kind: 'rate_limited' });
    const forbidden = vi.fn<typeof fetch>().mockResolvedValue(new Response('{"message":"Forbidden"}', { status: 403 }));
    await expect(adapter(environment(forbidden)).track({ number: NUMBER })).rejects.toMatchObject({ kind: 'transport' });
    const moved = vi.fn<typeof fetch>().mockResolvedValue(new Response('', { status: 302, headers: { Location: 'https://www.swacargo.com/' } }));
    await expect(adapter(environment(moved)).track({ number: NUMBER })).rejects.toMatchObject({ kind: 'transport' });
  });
});
