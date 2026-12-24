import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { viewerText } from '../../testing/viewerText.js';
import { adapter, LOOKUP } from './adapter.js';
import { normalizeXpedistNumber, parseXpedistReply } from './parser.js';

const fixture = (name: string) => readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8');
const found = fixture('found.json');
const missing = fixture('not-found.json');
const reply = JSON.parse(found);
const steps = (...codes: string[]) => codes.map((status, index) => ({ id: `s${index}`, status, timestamp: `2026-03-14 08:0${index}:00`, location: 'N/A' }));
const withOrder = (fields: Record<string, unknown>) => JSON.stringify({ ...reply, ...fields });
const environment = (fetcher: typeof fetch) => ({ fetcher, recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });

describe('Xpedist', () => {
  it('reads the steps newest first on UTC, titled and staged as the page reads them, with the sender and recipient', () => {
    const result = parseXpedistReply(found, ' xpdtest00001 ');
    expect(result.events!.map(({ time, description, stage, provider_code }) => [time, description, stage, provider_code])).toEqual([
      ['2026-03-14T09:12:44.512Z', 'Colet livrat', 'delivered', 'delivered'],
      ['2026-03-14T08:33:10.000Z', 'În drum spre destinatar', 'out_for_delivery', 'in_transit'],
      ['2026-03-14T08:31:57.000Z', 'Colet preluat', 'accepted', 'picked_up'],
      ['2026-03-14T08:05:03.000Z', 'Curierul este pe drum', 'registered', 'in_transit'],
      ['2026-03-14T08:02:40.000Z', 'Comandă confirmată', 'registered', 'confirmed'],
      ['2026-03-14T07:58:12.000Z', 'Comandă plasată', 'registered', 'pending'],
    ]);
    expect(result).toMatchObject({ status: 'delivered', current_stage: 'delivered', current_stage_source: 'carrier_map', provider_code: 'delivered',
      last_status_text: 'Colet livrat', last_update: '2026-03-14T09:12:44.512Z', expected_delivery: null, service_name: 'Standard' });
    expect(result).toMatchObject({ sender_name: 'Example SRL', receiver_name: 'Example Recipient', receiver_address: 'Strada Model 2\nCluj-Napoca' });
    const kept = JSON.stringify(result);
    for (const personal of ['Strada Exemplu', 'Example Sender', 'example.com', '+40']) expect(kept, personal).not.toContain(personal);
    for (const personal of ['Strada Model', 'Example Recipient']) expect(viewerText(result), personal).not.toContain(personal);
    expect(parseXpedistReply(withOrder({ sender: { type: 'person', name: 'Example Sender' } }), 'XPDTEST00001').sender_name).toBe('Example Sender');
    const bare = parseXpedistReply(withOrder({ sender: { name: 'N/A' }, recipient: { name: '', address: 'null, null' } }), 'XPDTEST00001');
    for (const field of ['sender_name', 'receiver_name', 'receiver_address']) expect(bare).not.toHaveProperty(field);
  });

  it('tells a return after a failed delivery from the Retur Instant round trip, and reads a cancellation and a new code', () => {
    const failed = parseXpedistReply(withOrder({ status: 'delivered', timeline: steps('pending', 'confirmed', 'picked_up', 'in_transit', 'absent', 'retur', 'delivered') }), 'XPDTEST00001');
    expect(failed).toMatchObject({ status: 'exception', current_stage: 'returned', last_status_text: 'Retur finalizat' });
    expect(failed.events!.slice(0, 3).map(({ stage }) => stage)).toEqual(['returned', 'exception', 'failed_attempt']);
    const back = parseXpedistReply(withOrder({ status: 'in_transit', timeline: steps('pending', 'picked_up', 'in_transit', 'absent', 'retur', 'in_transit') }), 'XPDTEST00001');
    expect(back).toMatchObject({ status: 'exception', current_stage: 'exception' });
    expect(back.events!.slice(0, 3).map(({ stage, return_state }) => [stage, return_state]))
      .toEqual([['exception', 'under_way'], ['exception', 'under_way'], ['failed_attempt', undefined]]);
    const roundTrip = parseXpedistReply(withOrder({ status: 'retur', timeline: steps('pending', 'picked_up', 'in_transit', 'retur'),
      packageDetails: { service: 'instantRetur' } }), 'XPDTEST00001');
    expect(roundTrip).toMatchObject({ status: 'in_transit', current_stage: 'in_transit', last_status_text: 'Retur către expeditor', service_name: 'Retur Instant' });
    expect(parseXpedistReply(withOrder({ status: 'delivered', timeline: steps('pending', 'picked_up', 'retur', 'delivered') }), 'XPDTEST00001'))
      .toMatchObject({ current_stage: 'delivered', last_status_text: 'Retur finalizat' });
    const waiting = parseXpedistReply(withOrder({ status: 'pending', timeline: steps('pending', 'confirmed', 'pending') }), 'XPDTEST00001');
    expect(waiting).toMatchObject({ status: 'pending', current_stage: 'registered', last_status_text: 'Comandă în așteptare' });
    expect(parseXpedistReply(withOrder({ status: 'cancelled', timeline: steps('pending', 'cancelled') }), 'XPDTEST00001'))
      .toMatchObject({ status: 'exception', current_stage: 'exception', last_status_text: 'Comandă anulată' });
    const unknown = parseXpedistReply(withOrder({ status: 'on_hold', timeline: steps('pending', 'on_hold') }), 'XPDTEST00001');
    expect(unknown).toMatchObject({ status: 'unknown', last_status_text: 'on_hold' });
    expect(unknown).not.toHaveProperty('current_stage');
    const offset = parseXpedistReply(withOrder({ timeline: [{ id: 'a', status: 'pending', timestamp: '2026-03-14T10:00:00+02:00' }, { id: 'b', status: 'confirmed', timestamp: null }] }), 'XPDTEST00001');
    expect(offset.events!.map(({ time }) => time)).toEqual([undefined, '2026-03-14T08:00:00.000Z']);
    expect(offset.last_update).toBe('2026-03-14T08:00:00.000Z');
  });

  it('reads a 404 with its message as not found, an order without steps as no history, and another AWB as inconclusive', () => {
    expect(() => parseXpedistReply(missing, 'XPDZZZZ00001', 404)).toThrow(expect.objectContaining({ kind: 'not_found' }));
    expect(() => parseXpedistReply(withOrder({ timeline: [] }), 'XPDTEST00001')).toThrow(expect.objectContaining({ name: 'NoHistoryError' }));
    expect(() => parseXpedistReply(found, 'XPDTEST00002')).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    // A legacy code's order may answer under its current AWB.
    expect(parseXpedistReply(found, 'XPDMTIzNDU=')).toMatchObject({ current_stage: 'delivered' });
  });

  it('refuses a browser check and replies it cannot read', () => {
    expect(() => parseXpedistReply('<html><title>Just a moment...</title></html>', 'XPDTEST00001')).toThrow(expect.objectContaining({ kind: 'challenge' }));
    for (const [body, status] of [['<html></html>', 200], ['<html>404</html>', 404], ['{}', 404], ['[]', 200], [withOrder({ timeline: {} }), 200],
      [withOrder({ sender: null }), 200], [withOrder({ timeline: ['x'] }), 200], [withOrder({ timeline: [{ status: 'pending', timestamp: '14.03.2026 10:00' }] }), 200],
      [withOrder({ timeline: [{ status: 'pending', timestamp: '2026-02-30 10:00:00' }] }), 200]] as const) {
      expect(() => parseXpedistReply(body, 'XPDTEST00001', status), body.slice(0, 60)).toThrow(expect.objectContaining({ kind: 'schema' }));
    }
  });

  it('takes the current layout as the page repairs it, and a legacy code with its case put back', () => {
    expect(normalizeXpedistNumber('xpd test 0000 l')).toBe('XPDTEST00001');
    expect(normalizeXpedistNumber('xpdtestoooo1')).toBe('XPDTEST00001');
    expect(normalizeXpedistNumber('XPDMTIzNDU')).toBe('XPDMTIzNDU=');
    expect(normalizeXpedistNumber('XPDMTIZNDU=')).toBe('XPDMTIzNDU=');
    for (const number of ['XPDTEST0000U', 'XPD', 'XPDMA==', 'MTIzNDU=', 'TEST00001', 'XPDTEST00001;1']) {
      expect(() => normalizeXpedistNumber(number), number).toThrow(expect.objectContaining({ kind: 'invalid_input' }));
    }
  });

  it('asks for the AWB as the tracking page does, and reads a throttle and another HTTP answer apart', async () => {
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async () => new Response(missing, { status: 404, headers: { 'Content-Type': 'application/json' } }));
    const tracker = adapter(environment(fetcher));
    await expect(tracker.track({ number: 'xpdzzzz00001' })).rejects.toMatchObject({ kind: 'not_found' });
    await expect(tracker.recognize!('XPDZZZZ00001')).resolves.toEqual({ known: false });
    expect(String(fetcher.mock.calls[0]![0])).toBe(`${LOOKUP}?awb=XPDZZZZ00001`);
    expect(String(fetcher.mock.calls.at(-1)![0])).toBe(`${LOOKUP}?awb=XPDZZZZ00001`);
    const answered = vi.fn<typeof fetch>().mockImplementation(async () => new Response(found, { status: 200 }));
    await expect(adapter(environment(answered)).recognize!('XPDTEST00001')).resolves.toMatchObject({ known: true });
    await expect(tracker.track({ number: 'ABC123' })).rejects.toMatchObject({ kind: 'invalid_input' });
    const throttled = vi.fn<typeof fetch>().mockResolvedValue(new Response('', { status: 429 }));
    await expect(adapter(environment(throttled)).track({ number: 'XPDTEST00001' })).rejects.toMatchObject({ kind: 'rate_limited' });
    const moved = vi.fn<typeof fetch>().mockResolvedValue(new Response('', { status: 302, headers: { Location: '/login' } }));
    await expect(adapter(environment(moved)).track({ number: 'XPDTEST00001' })).rejects.toMatchObject({ kind: 'transport' });
  });
});
