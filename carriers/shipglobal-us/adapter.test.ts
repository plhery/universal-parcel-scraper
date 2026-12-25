import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { normalizeShipglobalUsNumber, parseShipglobalUs } from './parser.js';

const NUMBER = 'FFUSA7416302';
const fixture = () => JSON.parse(readFileSync(new URL('./fixtures/tracking.json', import.meta.url), 'utf8'));

describe('ShipGlobal US history', () => {
  it('binds its own waybill and retains all distinct checkpoints, including repeated delivery labels', () => {
    const result = parseShipglobalUs(fixture(), NUMBER);
    expect(result).toMatchObject({ status: 'delivered', current_stage: 'delivered', provider_code: 'Delivered',
      last_update: null, last_update_local: '2026-07-04T10:20:30', receiver_address: 'NSW Australia' });
    expect(result.events).toHaveLength(4);
    expect(result.events!.map(event => event.stage)).toEqual(['delivered', 'in_transit', 'delivered', 'in_transit']);
    expect(result.events!.every(event => !event.time && !event.location)).toBe(true);
    expect(JSON.stringify(result)).not.toContain('private-proof');
    expect(result).not.toHaveProperty('delivery_carrier'); expect(result).not.toHaveProperty('timezone');
  });

  it('keeps the recipient a checkpoint names in its words, without its links', () => {
    const data = fixture();
    data.data[0]['0'].description = 'Delivered https://example.invalid/private-proof Recipient: Jane Example Phone: 000 000 0000';
    const result = parseShipglobalUs(data, NUMBER);
    expect(result.events![0]).toMatchObject({ description: 'Delivered Recipient: Jane Example Phone: 000 000 0000', stage: 'delivered' });
  });

  it('reads the shipment data before the pickup, whose summary gives the wording instead of the code', () => {
    const data = { response: 'success', data: [{ 0: { date: '2026-07-01 20:40:00', description: 'Data Received', location: null, status: 'Information Recieved' },
      CurrentStatus: 'Data Received', waybill: NUMBER, 'Shipment Date': '0000-00-00', Destination: 'LONDON United Kingdom', pod: '' }] };
    expect(parseShipglobalUs(data, NUMBER)).toMatchObject({ status: 'pending', current_stage: 'registered', provider_code: 'Information Recieved',
      last_status_text: 'Data Received', last_update_local: '2026-07-01T20:40:00', events: [{ local_time: '2026-07-01T20:40:00', description: 'Data Received', stage: 'registered' }] });
    data.data[0]!.CurrentStatus = 'In Transit';
    expect(() => parseShipglobalUs(data, NUMBER)).toThrow(expect.objectContaining({ kind: 'schema' }));
  });

  it('reads a list that skips an index, a list-form description and location, and a summary naming an older checkpoint', () => {
    const data = { response: 'success', data: [{
      0: { date: '2026-07-06 08:00:00', description: { 0: 'Data Received' }, location: {}, status: 'In Transit' },
      2: { date: '2026-07-05 22:15:00', description: 'Left JFK airport', location: 'New York', status: 'In Transit' },
      3: { date: '2026-07-04 10:00:00', description: 'Received at JFK HUB', location: [], status: 'Picked Up' },
      4: { date: '2026-07-03 09:00:00', description: 'Data Received', location: null, status: 'Information Recieved' },
      CurrentStatus: 'Left JFK airport', waybill: NUMBER, 'Shipment Date': '2026-07-03', Destination: 'Example Town', pod: '' }] };
    const result = parseShipglobalUs(data, NUMBER);
    expect(result).toMatchObject({ status: 'in_transit', current_stage: 'in_transit', provider_code: 'In Transit',
      last_status_text: 'In Transit', last_update_local: '2026-07-06T08:00:00' });
    expect(result.events!.map(event => [event.description, event.stage, event.location ?? ''])).toEqual([
      ['In Transit', 'in_transit', ''], ['Left JFK airport', 'in_transit', 'New York'],
      ['Received at JFK HUB', 'accepted', ''], ['Data Received', 'registered', '']]);
  });

  it('keeps a first row stamped in UTC as an instant and reads the surely newer wall-clock scan after it as current', () => {
    const record = {
      0: { date: '2026-07-03T01:10:20Z', description: 'Tendered for Delivery', location: '', status: 'Picked Up' },
      2: { date: '2026-07-09 18:00:00', description: 'Left JFK airport', location: 'Example Town', status: 'In Transit' },
      3: { date: '2026-07-08 12:30:00', description: 'Received at JFK HUB', location: 'New York, US', status: 'Picked Up' },
      4: { date: '2026-07-03 01:10:00', description: 'Data Received', location: null, status: 'Information Recieved' },
      CurrentStatus: 'Left JFK airport', waybill: NUMBER, 'Shipment Date': '2026-07-03', Destination: 'Example Town', pod: '' };
    const data = { response: 'success', data: [record] };
    const result = parseShipglobalUs(data, NUMBER);
    expect(result).toMatchObject({ status: 'in_transit', current_stage: 'in_transit', provider_code: 'In Transit',
      last_status_text: 'Left JFK airport', last_update: null, last_update_local: '2026-07-09T18:00:00' });
    expect(result.events![0]).toMatchObject({ time: '2026-07-03T01:10:20Z', description: 'Tendered for Delivery', stage: 'accepted' });
    expect(result.events![0]).not.toHaveProperty('local_time');
    // Within a day's offsets of the instant, a wall clock is not surely newer: the first row stays current.
    record[2].date = '2026-07-03 12:00:00'; record[3].date = '2026-07-03 05:00:00';
    expect(parseShipglobalUs(data, NUMBER)).toMatchObject({ provider_code: 'Picked Up', last_update: '2026-07-03T01:10:20Z' });
    expect(parseShipglobalUs(data, NUMBER)).not.toHaveProperty('last_update_local');
    // A wall-clock date with a T and no Z, or a Z after a spaced clock, stays malformed.
    for (const date of ['2026-07-03T01:10:20', '2026-07-03 01:10:20Z']) {
      record[0].date = date;
      expect(() => parseShipglobalUs(data, NUMBER)).toThrow(expect.objectContaining({ kind: 'schema' }));
    }
  });

  it('reads an older record, whose clocks are all instants with a fraction and whose summary is empty, by its newest checkpoint', () => {
    const record = {
      0: { date: '2026-03-03T18:54:00.000Z', description: 'Shipment delivered', location: '', status: 'Delivered' },
      1: { date: '2026-03-03T18:54:00.000Z', description: 'Delivered', location: 'Example Town, EXAMPLE, BR   ', status: 'Delivered' },
      2: { date: '2026-03-03T13:28:00.000Z', description: 'Shipment out for delivery', location: '', status: 'In Transit' },
      CurrentStatus: '', waybill: NUMBER, 'Shipment Date': '2026-02-24', Destination: 'EX Brazil', pod: '' };
    const read = (data: object) => parseShipglobalUs({ response: 'success', data: [data] }, NUMBER);
    const result = read(record);
    expect(result).toMatchObject({ status: 'delivered', current_stage: 'delivered', last_status_text: 'Shipment delivered', last_update: '2026-03-03T18:54:00Z' });
    expect(result.events!.map(event => [event.time, event.description, event.location ?? '', event.stage])).toEqual([
      ['2026-03-03T18:54:00Z', 'Shipment delivered', '', 'delivered'],
      ['2026-03-03T18:54:00Z', 'Delivered', 'Example Town, EXAMPLE, BR', 'delivered'],
      ['2026-03-03T13:28:00Z', 'Shipment out for delivery', '', 'in_transit']]);
    for (const wrong of ['2026-03-03T18:54:00.000', '2026-02-30T18:54:00.000Z', '2026-03-03T18:54:00.Z']) {
      expect(() => read({ ...record, 0: { ...record[0], date: wrong } }), wrong).toThrow(expect.objectContaining({ kind: 'schema' }));
    }
    expect(() => read({ ...record, CurrentStatus: ['Delivered'] })).toThrow(expect.objectContaining({ kind: 'schema' }));
  });

  it('keeps the exact ambiguous 400 reply inconclusive, separately from malformed or success replies', () => {
    expect(() => parseShipglobalUs({ message: 'Invalid tracking number' }, NUMBER, 400)).toThrow(expect.objectContaining({ kind: 'indeterminate', reason: 'portal_not_found' }));
    expect(() => parseShipglobalUs({ message: 'Invalid tracking number' }, NUMBER)).toThrow(expect.objectContaining({ kind: 'schema' }));
    expect(() => parseShipglobalUs(fixture(), NUMBER, 400)).toThrow(expect.objectContaining({ kind: 'schema' }));
    expect(() => parseShipglobalUs({ response: 'error', message: 'Rate limit' }, NUMBER)).toThrow(expect.objectContaining({ kind: 'rate_limited' }));
  });

  it('rejects another whole identity, extra records, a summary naming no checkpoint, other field shapes, long indices and impossible clocks', () => {
    for (const mutate of [
      (p: ReturnType<typeof fixture>) => { p.data[0].waybill += '0'; },
      (p: ReturnType<typeof fixture>) => { p.data.push(p.data[0]); },
      (p: ReturnType<typeof fixture>) => { p.data[0].CurrentStatus = 'Returned'; },
      (p: ReturnType<typeof fixture>) => { p.data[0]['1'].description = { note: 'In transit' }; },
      (p: ReturnType<typeof fixture>) => { p.data[0]['10000'] = p.data[0]['1']; },
      (p: ReturnType<typeof fixture>) => { p.data[0]['0'].date = '2026-02-30 10:20:30'; },
    ]) {
      const data = fixture(); mutate(data);
      expect(() => parseShipglobalUs(data, NUMBER)).toThrow(expect.objectContaining({ kind: 'schema' }));
    }
  });

  it('keeps new source codes visible and caps distinct checkpoints without discarding duplicates as truncation', () => {
    const data = fixture(); data.data[0].CurrentStatus = data.data[0]['0'].status = 'New logistics phase';
    expect(parseShipglobalUs(data, NUMBER).status).toBe('unknown');
    for (let i = 4; i < 101; i++) data.data[0][i] = { ...data.data[0]['0'], description: `Logistics activity ${i}` };
    expect(parseShipglobalUs(data, NUMBER)).toMatchObject({ history_truncated: true });
    expect(parseShipglobalUs(data, NUMBER).events).toHaveLength(100);
    expect(normalizeShipglobalUsNumber(' ffusa 7416302 ')).toBe(NUMBER);
    expect(() => normalizeShipglobalUsNumber('SG987654321')).toThrow(expect.objectContaining({ reason: 'unsupported_reference' }));
  });
});
