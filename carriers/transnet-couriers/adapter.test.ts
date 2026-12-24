import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { viewerText } from '../../testing/viewerText.js';
import { adapter, LOOKUP } from './adapter.js';
import { parseTransnetPage, readTransnetClock } from './parser.js';

const fixture = (name: string) => readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8');
const found = fixture('found.html');
const missing = fixture('not-found.html');
const environment = (fetcher: typeof fetch) => ({ fetcher, recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });

/** The found page with some labelled fields set to other values. */
function withFields(fields: Record<string, string>, page = found): string {
  return Object.entries(fields).reduce((html, [id, value]) => html.replace(new RegExp(`(<span\\b[^>]*\\bid="${id}"[^>]*>)[\\s\\S]*?(</span>)`),
    (_, open: string, close: string) => `${open}${value}${close}`), page);
}

describe('Transnet Couriers', () => {
  it('reads the booking and the proof of delivery at their wall clocks, with the delivery agent, and drops references and contents', () => {
    const result = parseTransnetPage(found, ' tn20260302001 ');
    expect(result.events).toEqual([
      { local_time: '2026-03-04T10:32:00', description: 'Delivered', stage: 'delivered', stage_source: 'carrier_map' },
      { local_time: '2026-03-02', description: 'Booked', stage: 'registered', stage_source: 'carrier_map' },
    ]);
    expect(result).toMatchObject({ status: 'delivered', current_stage: 'delivered', last_status_text: 'Delivered', last_update: null,
      last_update_local: '2026-03-04T10:32:00', expected_delivery: null, delivery_carrier: 'ups', delivery_tracking_number: '1Z999AA10123456784' });
    expect(result).toMatchObject({ receiver_address: 'EXAMPLE LTD\n1 EXAMPLE STREET\nLEEDS\nLS1 1AA', signed_by: 'J EXAMPLE', delivery_note: 'LEAVE WITH RECEPTION' });
    for (const value of ['EXAMPLE', 'RECEPTION']) expect(viewerText(result), value).not.toContain(value);
    expect(JSON.stringify(result)).not.toMatch(/PO-EXAMPLE|DOCUMENTS|2\.5/);
  });

  it('reads a booked consignment as pending, and keeps the agent waybill only when it is that carrier\'s own', () => {
    const booked = parseTransnetPage(withFields({ lblPODDate: '', lblPODName: '', lblPODTime: '', lblDeliveryAgent: 'Our own van' }), 'TN20260302001');
    expect(booked).toMatchObject({ status: 'pending', current_stage: 'registered', last_status_text: 'Booked', last_update_local: '2026-03-02' });
    expect(booked).not.toHaveProperty('delivery_tracking_number');
    const bare = parseTransnetPage(withFields({ lblPODDate: '', lblPODTime: '', lblCneeAddr: '', lblSpclInstructions: '' }), 'TN20260302001');
    for (const name of ['receiver_address', 'signed_by', 'delivery_note']) expect(bare).not.toHaveProperty(name);
    expect(parseTransnetPage(withFields({ lblAgentHAWB: 'TN20260302001' }), 'TN20260302001')).not.toHaveProperty('delivery_carrier');
  });

  it('reads British, ISO and month-name dates, with or without a clock', () => {
    expect(readTransnetClock('04/03/2026', '10:32')).toBe('2026-03-04T10:32:00');
    expect(readTransnetClock('04/03/2026 00:00:00')).toBe('2026-03-04');
    expect(readTransnetClock('04/03/2026 2:05:09 PM')).toBe('2026-03-04T14:05:09');
    expect(readTransnetClock('2026-03-04', '9.05')).toBe('2026-03-04T09:05:00');
    expect(readTransnetClock('4 Mar 2026')).toBe('2026-03-04');
    expect(readTransnetClock('04-Mar-2026', '12:00 AM')).toBe('2026-03-04T00:00:00');
    for (const [date, time] of [['31/02/2026', ''], ['03/04', ''], ['04/03/2026', '25:00'], ['yesterday', '']]) {
      expect(readTransnetClock(date!, time), `${date} ${time}`).toBeNull();
    }
  });

  it('reads the blank page as not found, details without a date as no history, and another number or an error as inconclusive', () => {
    expect(() => parseTransnetPage(missing, 'ZZ0000000001')).toThrow(expect.objectContaining({ kind: 'not_found' }));
    expect(() => parseTransnetPage(missing, 'ZZ0000000002')).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    expect(() => parseTransnetPage(withFields({ lblDate: '', lblPODDate: '' }), 'TN20260302001')).toThrow(expect.objectContaining({ name: 'NoHistoryError' }));
    expect(() => parseTransnetPage(withFields({ lblError: 'Database unavailable' }), 'TN20260302001')).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
  });

  it('refuses pages it cannot read', () => {
    for (const html of ['<html><body>Server Error in \'/\' Application.</body></html>', withFields({ lblDate: 'soon' }), withFields({ lblPODTime: '10h32' })]) {
      expect(() => parseTransnetPage(html, 'TN20260302001'), html.slice(0, 60)).toThrow(expect.objectContaining({ kind: 'schema' }));
    }
    expect(() => parseTransnetPage('<title>Just a moment...</title>', 'TN20260302001')).toThrow(expect.objectContaining({ kind: 'challenge' }));
  });

  it('opens the tracking link\'s page, and treats another HTTP answer as an unavailable tracker', async () => {
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async () => new Response(missing, { status: 200 }));
    const tracker = adapter(environment(fetcher));
    await expect(tracker.track({ number: 'zz00 0000 0001' })).rejects.toMatchObject({ kind: 'not_found' });
    await expect(tracker.recognize!('ZZ0000000001')).resolves.toEqual({ known: false });
    expect(String(fetcher.mock.calls[0]![0])).toBe(`${LOOKUP}?AWB=ZZ0000000001`);
    const answered = vi.fn<typeof fetch>().mockImplementation(async () => new Response(found, { status: 200 }));
    await expect(adapter(environment(answered)).recognize!('TN20260302001')).resolves.toMatchObject({ known: true });
    for (const number of ['TN2026;0001', 'ABCDEFGH', 'T1']) {
      await expect(tracker.track({ number }), number).rejects.toMatchObject({ kind: 'invalid_input' });
    }
    const throttled = vi.fn<typeof fetch>().mockResolvedValue(new Response('', { status: 429 }));
    await expect(adapter(environment(throttled)).track({ number: 'TN20260302001' })).rejects.toMatchObject({ kind: 'rate_limited' });
    const moved = vi.fn<typeof fetch>().mockResolvedValue(new Response('', { status: 302, headers: { Location: '/login.aspx' } }));
    await expect(adapter(environment(moved)).track({ number: 'TN20260302001' })).rejects.toMatchObject({ kind: 'transport' });
  });
});
