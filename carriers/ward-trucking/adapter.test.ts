import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { viewerText } from '../../testing/viewerText.js';
import { adapter, WARD_TRACE } from './adapter.js';
import { parseWard, wardNumber } from './parser.js';
import { statusMap } from './status.js';

const fixture = (name: string) => readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8');
// The fixtures' PROs are synthetic.
const PRO = '999-1234567';
const LONG = '99901234567';
const carrier = (fetcher: typeof fetch) => adapter({ fetcher, recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null, userAgent: 'SyntheticHost/1.0' });
const replying = (body: string, init: ResponseInit = {}) => vi.fn<typeof fetch>().mockImplementation(async () => new Response(body, { headers: { 'Content-Type': 'text/html; charset=UTF-8' }, ...init }));
// The delivered page with its movements cut to those before the given wording, and another status line.
const before = (wording: string, status: string) => {
  const page = fixture('delivered.html').replace('Status: Delivered', `Status: ${status}`);
  const rows = page.split('<div class="control movementclass">');
  const kept = rows.findIndex(row => row.includes(wording));
  return [rows[0], ...rows.slice(kept + 1)].join('<div class="control movementclass">');
};

describe('Ward Transport & Logistics tracker', () => {
  it('accepts a PRO as printed, as ten digits or as eleven, and asks the tracker with it', async () => {
    expect(wardNumber(' 999-1234567 ')).toEqual({ number: '9991234567', pro: PRO });
    expect(wardNumber(LONG)).toEqual({ number: LONG, pro: PRO });
    for (const raw of ['99-1234567', '99911234567', '999-123456', 'W991234567']) {
      expect(() => wardNumber(raw)).toThrow(expect.objectContaining({ kind: 'invalid_input' }));
    }
    const fetcher = replying(fixture('delivered.html'));
    await carrier(fetcher).track({ number: LONG });
    const url = new URL(String(fetcher.mock.calls[0]![0]));
    expect(`${url.origin}${url.pathname}`).toBe(WARD_TRACE);
    expect(url.searchParams.get('pro')).toBe(LONG);
    expect(fetcher.mock.calls[0]![1]).toMatchObject({ method: 'GET', signal: expect.any(AbortSignal), headers: { 'User-Agent': 'SyntheticHost/1.0' } });
  });

  it('reads the movements newest first as wall clocks, the signature only as a field', async () => {
    const result = await carrier(replying(fixture('delivered.html'))).track({ number: PRO });
    expect(result).toMatchObject({
      status: 'delivered', current_stage: 'delivered', current_stage_source: 'carrier_map', last_status_text: 'Delivered',
      last_update: null, last_update_local: '2025-03-12T14:15:00', expected_delivery: null, weight_kg: 226.796,
    });
    expect(result.events).toEqual([
      { local_time: '2025-03-12T14:15:00', location: 'Synthetic Town, PA 19999', description: 'Delivered.', stage: 'delivered', stage_source: 'carrier_map' },
      { local_time: '2025-03-12T08:05:00', location: 'Harrisburg', description: 'Out for delivery.', stage: 'out_for_delivery', stage_source: 'carrier_map' },
      { local_time: '2025-03-11T13:31:00', description: 'New delivery appointment - 031225.' },
      { local_time: '2025-03-11T05:30:00', location: 'Harrisburg', description: 'Arrived at delivering facility.', stage: 'in_transit', stage_source: 'carrier_map' },
      { local_time: '2025-03-10T21:30:00', location: 'Altoona', description: 'Trailer departed.', stage: 'in_transit', stage_source: 'carrier_map' },
      { local_time: '2025-03-10T11:00:00', location: 'Altoona', description: 'Shipment en route or at origin facility', stage: 'accepted', stage_source: 'carrier_map' },
    ]);
    expect(result).toMatchObject({ sender_name: 'SYNTHETIC SHIPPER CO', receiver_name: 'SYNTHETIC CONSIGNEE INC',
      receiver_address: '2 SAMPLE ST\nSYNTHETIC TOWN, PA 19999', signed_by: 'SYNTHETIC SIGNER' });
    for (const hidden of ['SIGNER', 'CONSIGNEE', 'SAMPLE ST']) expect(viewerText(result)).not.toContain(hidden);
    for (const dropped of ['EXAMPLE WAY', 'SYNTHETIC-BOL', 'SYNTHETIC-PO']) expect(JSON.stringify(result)).not.toContain(dropped);
  });

  it('names nobody where the page leaves the parties empty, and no signer before the delivery', () => {
    const empty = parseWard(fixture('delivered.html').replace(/<p>\s*(?:SYNTHETIC (?:SHIPPER|CONSIGNEE|TOWN)|1 EXAMPLE|2 SAMPLE|ALTOONA|16699|19999)[^<]*<\/p>/g, '<p></p>')
      .replace('Received by SYNTHETIC SIGNER.', 'Received by .'), PRO);
    for (const field of ['sender_name', 'receiver_name', 'receiver_address', 'signed_by']) expect(empty).not.toHaveProperty(field);
    expect(parseWard(before('Delivered.', 'Out for Delivery'), PRO)).not.toHaveProperty('signed_by');
  });

  it('puts the newest staged movement ahead of a status line it cannot read, with the appointment or the due day as the estimate', () => {
    const moving = parseWard(before('Out for delivery.', 'En Route'), PRO);
    expect(moving).toMatchObject({
      status: 'in_transit', current_stage: 'in_transit', last_status_text: 'En Route',
      last_update_local: '2025-03-11T13:31:00', expected_delivery: '2025-03-12 08:00–16:00',
    });
    // Without hours that open a window, the day stands alone.
    for (const hours of ['', '16:00 - 08:00', '00:00 - 00:00', '08:00 - 26:00']) {
      expect(parseWard(before('Out for delivery.', 'En Route').replace('08:00 - 16:00', hours), PRO), hours).toMatchObject({ expected_delivery: '2025-03-12' });
    }
    expect(parseWard(before('New delivery appointment', 'En Route'), PRO)).toMatchObject({ expected_delivery: '2025-03-11' });
    // A change that names no day undoes the appointment, unless the new one is written with it.
    const change = (minute: string) => before('Out for delivery.', 'En Route').replace('<div class="control movementclass">',
      `<div class="control movementclass">\n    <label for="">03/11/2025 ${minute} PM &mdash; </label>    Delivery appointment change - tment  to ed.....</div>\n$&`);
    expect(parseWard(change('03:10'), PRO)).toMatchObject({ expected_delivery: '2025-03-11' });
    expect(parseWard(change('01:31'), PRO)).toMatchObject({ expected_delivery: '2025-03-12 08:00–16:00' });
    expect(moving.events).toHaveLength(4);
    const out = parseWard(before('Delivered.', 'Out for Delivery'), PRO);
    expect(out).toMatchObject({ status: 'out_for_delivery', current_stage: 'out_for_delivery', last_status_text: 'Out for Delivery' });
  });

  it('keeps a status line without movements as a summary', () => {
    const page = fixture('delivered.html').replace(/<div class="control movementclass">[\s\S]*?<\/div>\n/g, '');
    expect(parseWard(page, PRO)).toMatchObject({ status: 'delivered', summary_only: true, events: [], last_update: null });
    const blank = page.replace('Status: Delivered', 'Status: ');
    expect(() => parseWard(blank, PRO)).toThrow(expect.objectContaining({ kind: 'indeterminate', reason: 'listed' }));
  });

  it('reads the wordings whole and leaves delivery appointments without a stage', () => {
    expect(statusMap.stage(null, 'delivered.')).toBe('delivered');
    expect(statusMap.stage(null, 'delivered satisfactorily.')).toBe('delivered');
    expect(statusMap.stage(null, 'out for delivery.')).toBe('out_for_delivery');
    expect(statusMap.stage(null, 'shipment unloaded at pickup facility.')).toBe('accepted');
    expect(statusMap.stage(null, 'arrived at local facility.')).toBe('in_transit');
    expect(statusMap.stage(null, 'new delivery appointment - 031225.')).toBeUndefined();
    expect(statusMap.gapNote!(null, 'new delivery appointment - 031225.')).toMatch(/appointment/);
    expect(statusMap.gapNote!(null, 'delivery appointment change - tment to ed.....')).toMatch(/appointment/);
    expect(statusMap.gapNote!(null, 'trailer departed.')).toBeUndefined();
  });

  it('answers not found only on the tracker\'s own status line, bound to the PRO', async () => {
    await expect(carrier(replying(fixture('not-found.html'))).track({ number: '999-0000000' })).rejects.toMatchObject({ kind: 'not_found' });
    await expect(carrier(replying(fixture('not-found.html'))).track({ number: PRO })).rejects.toMatchObject({ kind: 'indeterminate' });
    const other = fixture('not-found.html').replace('Pro is not in Ward system', 'The system is down for maintenance');
    await expect(carrier(replying(other)).track({ number: '999-0000000' })).rejects.not.toMatchObject({ kind: 'not_found' });
  });

  it('binds the page to the whole PRO and keeps failure kinds', async () => {
    const another = fixture('delivered.html').replace(`Pro Numbers: ${PRO}`, 'Pro Numbers: 999-1234568');
    await expect(carrier(replying(another)).track({ number: PRO })).rejects.toMatchObject({ kind: 'indeterminate' });
    const unnamed = fixture('delivered.html').replace(`Pro Numbers: ${PRO}`, 'Pro Numbers:');
    await expect(carrier(replying(unnamed)).track({ number: PRO })).rejects.toMatchObject({ kind: 'schema' });
    const twice = fixture('delivered.html').replace('<div class="visible_group">', '<div class="visible_group"></div><div class="visible_group">');
    await expect(carrier(replying(twice)).track({ number: PRO })).rejects.toMatchObject({ kind: 'schema' });
    const badClock = fixture('delivered.html').replace('03/12/2025 02:15 PM', '2025-03-12 14:15');
    await expect(carrier(replying(badClock)).track({ number: PRO })).rejects.toMatchObject({ kind: 'schema' });
    const noStatus = fixture('delivered.html').replace('Status: Delivered', 'Delivered');
    await expect(carrier(replying(noStatus)).track({ number: PRO })).rejects.toMatchObject({ kind: 'schema' });
    await expect(carrier(replying('<html><title>Just a moment...</title></html>')).track({ number: PRO })).rejects.toMatchObject({ kind: 'challenge' });
    await expect(carrier(replying('<html><h1>Trace Shipment</h1><form></form></html>')).track({ number: PRO })).rejects.toMatchObject({ kind: 'schema' });
    await expect(carrier(replying('', { status: 503 })).track({ number: PRO })).rejects.not.toMatchObject({ kind: 'not_found' });
  });

  it('recognizes a PRO the tracker holds and declines one it does not', async () => {
    const found = carrier(replying(fixture('delivered.html')));
    await expect(found.recognize!(PRO, {})).resolves.toMatchObject({ known: true });
    const missing = carrier(replying(fixture('not-found.html')));
    await expect(missing.recognize!('999-0000000', {})).resolves.toEqual({ known: false });
  });
});
