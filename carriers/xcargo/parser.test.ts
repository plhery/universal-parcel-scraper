import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { MAX_BYTES, normalizeXcargoNumber, parseXcargo } from './parser.js';
import { statusMap, xcargoState } from './status.js';

const NUMBER = '9000000000000017';
const fixture = () => JSON.parse(readFileSync(new URL('./fixtures/delivered.json', import.meta.url), 'utf8'));
const missing = () => JSON.parse(readFileSync(new URL('./fixtures/unknown.json', import.meta.url), 'utf8'));

describe('X-Cargo group tracking parser', () => {
  it('binds both canonical numbers, dates the scans on GMT-6 and names the recipient town', () => {
    const result = parseXcargo(fixture(), NUMBER);
    expect(result).toMatchObject({ current_stage: 'delivered', status: 'delivered', provider_code: '360',
      last_status_text: 'Delivered', last_update: '2026-05-04T10:00:00-06:00', expected_delivery: null,
      receiver_address: 'Example Town, Example State' });
    expect(result.events).toHaveLength(10);
    expect(result.events![0]).toEqual({ time: '2026-05-04T10:00:00-06:00', provider_code: '360', description: 'Delivered',
      stage: 'delivered', stage_source: 'carrier_map' });
    expect(result.events!.every(row => row.time?.endsWith('-06:00'))).toBe(true);
    expect(JSON.stringify(result)).not.toMatch(/SYNTHETIC|example\.invalid|2040|9000000000000017|Fontylink|latitude|longitude/);
    expect(result).not.toHaveProperty('delivery_carrier'); expect(result).not.toHaveProperty('delivery_tracking_number');
  });

  it('puts the last of the rows of one second first, as the reply runs oldest first', () => {
    expect(parseXcargo(fixture(), NUMBER).events!.filter(row => row.time === '2026-05-03T12:00:00-06:00').map(row => row.provider_code))
      .toEqual(['311', '310']);
    const data = fixture(); data.data = data.data.slice(0, 6);
    expect(parseXcargo(data, NUMBER)).toMatchObject({ provider_code: '311', last_status_text: 'Recipient unavailable' });
  });

  it('requires exact whole identities and group scope before reading history', () => {
    for (const mutate of [
      (p: ReturnType<typeof fixture>) => { p.tracking_number += '9'; },
      (p: ReturnType<typeof fixture>) => { p.reference_tracking_number = '9000000000000018'; },
      (p: ReturnType<typeof fixture>) => { p.data[0].status_code.code = '360'; },
      (p: ReturnType<typeof fixture>) => { p.data[0].status_code = null; },
    ]) { const data = fixture(); mutate(data); expect(() => parseXcargo(data, NUMBER)).toThrow(expect.objectContaining({ kind: 'schema' })); }
    const other = fixture(); other.primary_client_name = 'OTHER_PLATFORM_CLIENT';
    expect(() => parseXcargo(other, NUMBER)).toThrow(expect.objectContaining({ kind: 'indeterminate', reason: 'unsupported_network' }));
  });

  it('recognizes only the exact HTTP404 absence envelope, not an empty or mixed success', () => {
    expect(() => parseXcargo(missing(), NUMBER, 404)).toThrow(expect.objectContaining({ kind: 'not_found' }));
    expect(() => parseXcargo(missing(), NUMBER)).toThrow(expect.objectContaining({ kind: 'schema' }));
    expect(() => parseXcargo({ ...missing(), data: [] }, NUMBER, 404)).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    const empty = fixture(); empty.data = [];
    expect(() => parseXcargo(empty, NUMBER)).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
  });

  it('validates calendar dates and seconds', () => {
    for (const value of ['2026-02-30 10:00:00', '2026-05-04 24:00:00', '2026-05-04 10:00:60', '2026-05-04', null]) {
      const data = fixture(); data.data[0].created_at = value;
      expect(() => parseXcargo(data, NUMBER)).toThrow(expect.objectContaining({ kind: 'schema' }));
    }
  });

  it('distinguishes acceptance, a station receipt, route assignment, actual dispatch, failed delivery and a return to the station', () => {
    expect(xcargoState('199')?.stage).toBe('accepted'); expect(xcargoState('200')?.stage).toBe('in_transit');
    expect(xcargoState('301')?.stage).toBe('in_transit'); expect(xcargoState('303')?.stage).toBe('out_for_delivery');
    // The line haul between the container's closing and the first station.
    expect(xcargoState('225')).toEqual({ description: 'In transit', stage: 'in_transit' });
    // A parcel moved to another driver's route stays in the station's rounds.
    expect(xcargoState('361')?.stage).toBe('in_transit');
    expect(xcargoState('311')?.stage).toBe('failed_attempt'); expect(xcargoState('206')?.stage).toBe('in_transit');
    expect(statusMap.stage('360', 'ignored private wording')).toBe('delivered');
  });

  it('keeps unmapped scans without claiming a truncated history and validates all source rows before dedupe and the cap', () => {
    const unknown = fixture(); unknown.data.at(-1).status_code.code = 999;
    const result = parseXcargo(unknown, NUMBER);
    expect(result).toMatchObject({ status: 'unknown', last_status_text: 'SYNTHETIC_FREE_WORDING' });
    expect(result).not.toHaveProperty('history_truncated');
    expect(result.events![0]?.provider_code).toBe('999');
    expect(result.events![0]?.stage).toBeUndefined();
    unknown.data.at(-1).status_code.activity = null;
    expect(parseXcargo(unknown, NUMBER).last_status_text).toBe('Tracking update');
    const repeated = fixture(); repeated.data.push({ ...repeated.data[9], id: 11 });
    expect(parseXcargo(repeated, NUMBER).events).toHaveLength(10);
    const capped = fixture(); capped.data = Array.from({ length: 101 }, (_, i) => ({ ...capped.data[0],
      created_at: '2026-05-01 08:' + String(Math.floor(i / 60)).padStart(2, '0') + ':' + String(i % 60).padStart(2, '0') }));
    expect(parseXcargo(capped, NUMBER)).toMatchObject({ history_truncated: true, events: expect.any(Array) });
    expect(parseXcargo(capped, NUMBER).events).toHaveLength(100);
    capped.data[0].created_at = null;
    expect(() => parseXcargo(capped, NUMBER)).toThrow(expect.objectContaining({ kind: 'schema' }));
    const large = fixture(); large.data = Array(501).fill(large.data[0]);
    expect(() => parseXcargo(large, NUMBER)).toThrow(expect.objectContaining({ kind: 'schema' }));
    expect(MAX_BYTES).toBe(1024 * 1024);
  });

  it('uses narrow input validation without reconstructing aliases or accepting partial numbers', () => {
    expect(normalizeXcargoNumber('9000 0000-0000 0017')).toBe(NUMBER);
    for (const value of ['900000000000001', '90000000000000170', 'XC' + NUMBER, '../' + NUMBER, 'x'.repeat(65)]) {
      expect(() => normalizeXcargoNumber(value)).toThrow(expect.objectContaining({ kind: 'invalid_input' }));
    }
  });
});
