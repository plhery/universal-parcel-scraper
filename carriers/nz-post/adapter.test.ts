import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { recognitionCandidates } from '../../core/catalog/recognition.js';
import { normalizeCarrierResult } from '../../core/result/index.js';
import { adapter, NzPostTracker } from './adapter.js';
import { normalizeNzPostNumber, parseNzPost } from './parser.js';
import { classifyNzPostStatus } from './status.js';
import { sameInstantIdentityPolicy } from '../../core/catalog/eventIdentity.js';
import { InvalidInputError } from '../../core/errors/index.js';
import { viewerText } from '../../testing/viewerText.js';

const NUMBER = '00000000000000000001';
const fixture = JSON.parse(readFileSync(new URL('./fixtures/delivered.json', import.meta.url), 'utf8'));
const payload = () => structuredClone(fixture);
const absent = () => ({ success: true, status_code: 2, results: [{ tracking_reference: NUMBER,
  errors: [{ code: 400002, message: 'Invalid parameter(s)', details: 'No data found for this Tracking Reference' }] }] });

describe('NZ Post exact-reference projection', () => {
  it('returns actual scans, UTC instants and depot names, and who signed', () => {
    const result = normalizeCarrierResult(parseNzPost(payload(), NUMBER));
    expect(result).toMatchObject({ status: 'delivered', current_stage: 'delivered', last_update: '2026-01-06T12:00:00Z',
      delivered_at: '2026-01-06T12:00:00Z', expected_delivery: null });
    expect(result.events?.map(event => event.stage)).toEqual(['delivered', 'out_for_delivery', 'in_transit', 'accepted', 'registered']);
    expect(result.events?.[0]).toMatchObject({ location: 'Example Depot', description: 'Delivered (Signed for by JANE EXAMPLE)', provider_code: '22' });
    expect(result.signed_by).toBe('JANE EXAMPLE');
    expect(viewerText(result)).not.toContain('JANE EXAMPLE');
    expect(JSON.stringify(result)).not.toMatch(/PRIVATE|seqref|run_name|source/);
    const declared = JSON.parse(readFileSync(new URL('./carrier.json', import.meta.url), 'utf8'));
    const evidence: Record<string, boolean> = { history: Boolean(result.events?.length),
      location: Boolean(result.events?.[0]?.location), delivered_at: Boolean(result.delivered_at) };
    for (const capability of declared.capabilities) expect(evidence[capability], capability).toBe(true);
  });

  it('says who signed, where a parcel was left and why it was not delivered', () => {
    const last = (change: Record<string, unknown>) => {
      const value = payload(); Object.assign(value.results[0].tracking_events.at(-1), { signed_by: null }, change);
      return parseNzPost(value, NUMBER);
    };
    expect(last({}).signed_by).toBe('JANE EXAMPLE');
    const left = last({ description: 'Left at the front door' });
    expect(left).toMatchObject({ last_status_text: 'Delivered (Left at the front door)', current_stage: 'delivered' });
    expect(left).not.toHaveProperty('signed_by');
    for (const name of ['-', 'https://example.invalid/signature.png', 7]) {
      expect(last({ description: 'Delivered', signed_by: { name } })).not.toHaveProperty('signed_by');
    }
    // Nobody signed: the authority to leave, or a photo, stands in the signer's place.
    for (const name of ['ACP000 ATL', '# PHOTO']) {
      expect(last({ description: 'Delivered', signed_by: { name } }), name).not.toHaveProperty('signed_by');
      expect(last({ description: `Signed for by: ${name}` }), name).not.toHaveProperty('signed_by');
    }
    expect(last({ description: 'Delivered', signed_by: { name: 'A MATLOCK' } }).signed_by).toBe('A MATLOCK');
    expect(last({ description: 'Delivered' }).last_status_text).toBe('Delivered');
    const missed = last({ status: 'Delivery attempted - refer to card', edifact_code: '52', description: 'No one was home at Example Town' });
    expect(missed).toMatchObject({ status: 'exception', current_stage: 'failed_attempt', last_status_text: 'Delivery attempted - refer to card (No one was home at Example Town)' });
    expect(missed).not.toHaveProperty('signed_by');
    // A movement's description adds nothing to its status.
    expect(parseNzPost(payload(), NUMBER).events?.map(event => event.description).slice(1))
      .toEqual(['With courier for delivery', 'Processed at depot', 'Collected from sender', 'Tracking number allocated to parcel']);
    // A courier's delivery ends with a support link, in HTML, which is no part of what happened.
    const courier = 'Your parcel has been delivered by your local courier driver based at Example Depot and signed for by "J EXAMPLE".';
    const link = ' Any questions? Please <a href="https://www.nzpost.co.nz/contact-support/assistance/parcels">contact us</a>';
    expect(last({ description: courier + link }).last_status_text).toBe(`Delivered (${courier})`);
    // The scan takes over the row stored under its short status.
    const { matches } = sameInstantIdentityPolicy('nz-post', { supportsScanMatching: true })!;
    const stored = { stage: 'delivered', description: 'Delivered', location: 'Example Depot', providerCode: '22' };
    expect(matches!({ ...stored, description: 'Delivered (Left at the front door)' }, stored)).toBe(true);
    expect(matches!({ ...stored, description: 'Delivered (Left at the front door)', location: 'Other Depot' }, stored)).toBe(false);
    expect(matches!({ ...stored, description: 'Delivered (Left at the front door)', providerCode: '5022' }, stored)).toBe(false);
    expect(matches!({ ...stored, description: `Delivered (${courier})` }, { ...stored, description: `Delivered (${courier}${link})` })).toBe(true);
    expect(matches!({ ...stored, description: 'Delivered (Left at the front door)' }, { ...stored, description: `Delivered (${courier}${link})` })).toBe(false);
  });

  it('names who signed for the last delivery alone', () => {
    // A signed delivery, the scans after it, and a delivery that names nobody.
    const after = (...between: [string, string][]) => {
      const value = payload(); const scans = value.results[0].tracking_events; const signed = scans.at(-1);
      const next = [...between, ['22', 'Delivered']].map(([edifact_code, status], index) => ({ ...signed, edifact_code, status,
        description: 'Left at the front door', signed_by: { name: '# PHOTO' }, date_time: `2026-01-07T0${index}:00:00Z` }));
      scans.push(...next);
      return parseNzPost(value, NUMBER);
    };
    for (const [code, status] of [['8', 'Processed at depot'], ['32', 'With courier for delivery'], ['52', 'Delivery attempted - refer to card'],
      ['141', 'Ready for collection']] as const) {
      const result = after([code, status]);
      expect(result, code).toMatchObject({ current_stage: 'delivered', delivered_at: '2026-01-07T01:00:00Z' });
      expect(result, code).not.toHaveProperty('signed_by');
    }
    // A second row of the same delivery, the authority to leave or an airline's late scan does not undo the signature.
    for (const between of [[], [['203', 'Authority to leave']], [['5064', 'In transit with airline']]] as [string, string][][]) {
      expect(after(...between).signed_by).toBe('JANE EXAMPLE');
    }
  });

  it('rejects unrelated, duplicated or expanded references and malformed envelopes', () => {
    const wrong = payload(); wrong.results[0].tracking_reference = '00000000000000000002';
    const punctuation = payload(); punctuation.results[0].tracking_reference = '0000000000 0000000001';
    const duplicates = payload(); duplicates.results.push(duplicates.results[0]);
    for (const value of [null, {}, { success: true, status_code: 1 }, wrong, punctuation, duplicates]) {
      expect(() => parseNzPost(value, NUMBER)).toThrowError(expect.objectContaining({ kind: 'schema' }));
    }
    const padding = payload(); padding.results[0].tracking_reference = ` ${NUMBER} `;
    expect(parseNzPost(padding, NUMBER).status).toBe('delivered');
  });

  it('accepts only the identity-bound absence signature and leaves unknown outcomes inconclusive', () => {
    expect(() => parseNzPost(absent(), NUMBER)).toThrowError(expect.objectContaining({ kind: 'not_found' }));
    const generic = absent(); generic.results[0]!.errors[0]!.details = 'Invalid reference';
    const incomplete = absent(); incomplete.results[0]!.errors.push(incomplete.results[0]!.errors[0]!);
    const mixed = { ...absent(), results: [{ ...absent().results[0], tracking_events: [] }] };
    const empty = payload(); empty.results[0].tracking_events = [];
    for (const value of [generic, incomplete, mixed, empty, { success: false, status_code: 2 },
      { success: true, status_code: 1, results: [] }]) {
      expect(() => parseNzPost(value, NUMBER)).toThrowError(expect.objectContaining({ kind: 'indeterminate' }));
    }
    const wrong = absent(); wrong.results[0]!.tracking_reference = '00000000000000000002';
    expect(() => parseNzPost(wrong, NUMBER)).toThrowError(expect.objectContaining({ kind: 'schema' }));
  });

  it.each(['2026-02-30T12:00:00Z', '2026-01-06T12:00:00+02:99', '2026-01-06T12:00:00+99:00', '12:00', '', null])(
    'keeps an unresolved newest clock %s from borrowing an older timestamp', (clock) => {
      const value = payload(); value.results[0].tracking_events.at(-1).date_time = clock;
      const result = parseNzPost(value, NUMBER);
      expect(result.status).toBe('delivered'); expect(result.last_update).toBeNull();
      expect(result.events?.[0]!.provider_code).toBe('22');
      expect(result.events?.[0]).not.toHaveProperty('time'); expect(result).not.toHaveProperty('delivered_at');
      if (clock) expect(result.events?.[0]).toMatchObject({ provider_time_text: clock });
    });

  it('preserves offsetless clocks, unknown latest status, stable ties and exact duplicate scans', () => {
    const local = payload(); local.results[0].tracking_events.at(-1).date_time = '2026-01-06T12:00:00';
    expect(parseNzPost(local, NUMBER)).toMatchObject({ last_update: null, last_update_local: '2026-01-06T12:00:00' });
    const unknown = payload(); Object.assign(unknown.results[0].tracking_events.at(-1), { status: 'Unmapped provider scan', edifact_code: '__proto__' });
    expect(parseNzPost(unknown, NUMBER)).toMatchObject({ status: 'unknown' });
    expect(parseNzPost(unknown, NUMBER)).not.toHaveProperty('current_stage');
    expect(parseNzPost(unknown, NUMBER).events?.[0]).not.toHaveProperty('stage');
    expect(classifyNzPostStatus('constructor')).toBeUndefined();
    const duplicate = payload(); duplicate.results[0].tracking_events.push({ ...duplicate.results[0].tracking_events.at(-1), seqref: 'another' });
    expect(parseNzPost(duplicate, NUMBER).events).toHaveLength(5);
    const tie = payload(); tie.results[0].tracking_events.at(-1).date_time = tie.results[0].tracking_events.at(-2).date_time;
    expect(parseNzPost(tie, NUMBER).events?.[0]!.provider_code).toBe('22');
  });

  it('takes back the Auckland clock NZ Post reads a scan abroad on, after the item leaves New Zealand', () => {
    const item = 'ZZ123456785NZ';
    const scan = (date_time: string, edifact_code: string, status: string, depot_name?: string) =>
      ({ date_time, edifact_code, status, ...(depot_name ? { depot_name } : {}), source: 'IPS' });
    const events = [
      scan('2026-08-06T01:55:10Z', '5007', 'International departure', 'EXAMPLE CITY'),
      scan('2026-08-07T09:23:00Z', '5064', 'In transit with airline', 'Hong Kong'),
      scan('2026-08-07T10:23:00Z', '5283', 'In transit with airline', 'Guangzhou'),
      scan('2026-08-08T21:05:00Z', '5015', 'International arrival', 'Hong Kong'),
      scan('2026-08-14T00:47:00Z', '5019', 'Held for clearance', 'EXAMPLE CITY'),
    ];
    const parse = (scans: typeof events) =>
      parseNzPost({ success: true, status_code: 1, results: [{ tracking_reference: item, tracking_events: scans }] }, item);
    const result = parse(events);
    // Hong Kong keeps one clock, which the scan at a town borrows. The departure and the airline's scans are as sent.
    expect(result.events?.map(event => event.time ?? `local ${String(event.local_time)}`)).toEqual([
      '2026-08-14T12:47:00+08:00', '2026-08-09T09:05:00+08:00', '2026-08-07T10:23:00Z', '2026-08-07T09:23:00Z', '2026-08-06T01:55:10Z']);
    expect(result).toMatchObject({ last_update: '2026-08-14T12:47:00+08:00' });
    // A scan at a town borrows the country of the nearest earlier scan naming one, an airline's included.
    const towns = parse(events.map(scan => scan.edifact_code === '5015' ? { ...scan, depot_name: 'EXAMPLE CITY' } : scan));
    expect(towns.events?.slice(0, 2).map(event => event.time)).toEqual(['2026-08-14T12:47:00+08:00', '2026-08-09T09:05:00+08:00']);
    const china = parse(events.map(scan => scan.edifact_code === '5015' ? { ...scan, depot_name: 'EXAMPLE CITY' }
      : scan.edifact_code === '5283' ? { ...scan, depot_name: 'China' } : scan));
    expect(china.events?.[0]?.time).toBe('2026-08-14T12:47:00+08:00');
    // A country with several clocks gives the one most of it lives on. With none named after the departure, the scans keep
    // NZ Post's Auckland reading.
    for (const [depot, arrival, processed] of [['United States', '2026-08-14T12:47:00-04:00', '2026-08-09T09:05:00-04:00'],
      [undefined, '2026-08-14T00:47:00Z', '2026-08-08T21:05:00Z']] as const) {
      const unplaced = parse(events.map(scan => scan.edifact_code === '5015' ? { ...scan, depot_name: 'EXAMPLE CITY' }
        : scan.edifact_code.startsWith('5') && scan.edifact_code !== '5007' && scan.edifact_code !== '5019' ? { ...scan, depot_name: depot } : scan));
      expect(unplaced.events?.slice(0, 2).map(event => event.time)).toEqual([arrival, processed]);
      expect(unplaced).toMatchObject({ last_update: arrival });
    }
    // An item arriving from abroad is scanned in New Zealand after its departure.
    const inbound = 'ZZ123456785CH';
    expect(parseNzPost({ success: true, status_code: 1, results: [{ tracking_reference: inbound, tracking_events: events }] }, inbound)
      .events?.[0]?.time).toBe('2026-08-14T00:47:00Z');
  });

  it("reads scans at Milan's office of exchange on Italy's clock rather than the airline's country's", () => {
    const item = 'ZZ123456785NZ';
    const scan = (date_time: string, edifact_code: string, status: string, depot_name?: string) =>
      ({ date_time, edifact_code, status, ...(depot_name ? { depot_name } : {}), source: 'IPS' });
    const events = [
      scan('2026-11-18T01:00:00Z', '5007', 'International departure', 'EXAMPLE CITY'),
      scan('2026-11-19T09:00:00Z', '5064', 'In transit with airline', 'United Kingdom'),
      scan('2026-11-20T21:37:00Z', '5015', 'International arrival', 'MILANO CSI'),
      scan('2026-11-22T19:26:00Z', '5017', 'At local/regional depot'),
    ];
    const result = parseNzPost({ success: true, status_code: 1, results: [{ tracking_reference: item, tracking_events: events }] }, item);
    expect(result.events?.slice(0, 2).map(event => event.time)).toEqual(['2026-11-23T08:26:00+01:00', '2026-11-21T10:37:00+01:00']);
  });

  it('keeps a parcel delivered when the airline reports its flight days later', () => {
    const item = 'ZZ123456785NZ';
    const scan = (date_time: string, edifact_code: string, status: string, depot_name?: string) =>
      ({ date_time, edifact_code, status, ...(depot_name ? { depot_name } : {}), source: 'IPS' });
    const events = [
      scan('2026-06-04T20:24:00Z', '5283', 'In transit with airline', 'John F. Kennedy Apt/New York'),
      scan('2026-06-08T17:20:00Z', '5022', 'Delivered'),
      scan('2026-06-10T23:33:00Z', '5283', 'In transit with airline', 'John F. Kennedy Apt/New York'),
    ];
    const parse = (rows: typeof events) => parseNzPost({ success: true, status_code: 1, results: [{ tracking_reference: item, tracking_events: rows }] }, item);
    const result = parse(events);
    expect(result).toMatchObject({ status: 'delivered', current_stage: 'delivered', delivered_at: expect.stringMatching(/^2026-06-0[89]T/) as string });
    expect(result.events?.[0]).toMatchObject({ stage: 'delivered', stage_source: 'none' });
    expect(parse(events.slice(0, 1))).toMatchObject({ current_stage: 'in_transit' });
  });

  it("takes back the Auckland clock NZ Post reads the origin post's scans on, until an item from abroad leaves", () => {
    const scan = (date_time: string, edifact_code: string, status: string, depot_name?: string) =>
      ({ date_time, edifact_code, status, ...(depot_name ? { depot_name } : {}), source: 'IPS' });
    const events = [
      scan('2026-10-01T01:51:00Z', '5000', 'Picked up/Collected'),
      scan('2026-10-08T20:34:00Z', '5002', 'Processed at outbound depot', 'EXAMPLE CITY'),
      scan('2026-10-08T20:57:00Z', '5007', 'International departure', 'EXAMPLE CITY'),
      scan('2026-10-12T00:07:13Z', '5057', 'Pending border clearance', 'AUCKLAND'),
      scan('2026-10-12T05:38:00Z', '5015', 'International arrival', 'AUCKLAND'),
      scan('2026-10-13T23:50:32Z', '5022', 'Delivered'),
    ];
    const parse = (item: string, scans = events) =>
      parseNzPost({ success: true, status_code: 1, results: [{ tracking_reference: item, tracking_events: scans }] }, item);
    // NZ Post read 14:51 at the origin post as 14:51 in Auckland (+13:00). The issuer's country gives the clock back.
    expect(parse('ZZ123456785CN').events?.map(event => [event.time, event.stage])).toEqual([
      ['2026-10-13T23:50:32Z', 'delivered'], ['2026-10-12T05:38:00Z', 'in_transit'], ['2026-10-12T00:07:13Z', 'in_transit'],
      ['2026-10-09T09:57:00+08:00', 'in_transit'], ['2026-10-09T09:34:00+08:00', 'in_transit'], ['2026-10-01T14:51:00+08:00', 'accepted']]);
    // A depot naming its country outranks the issuer.
    const named = parse('ZZ123456785CN', events.map(event => event.edifact_code === '5002' ? { ...event, depot_name: 'Japan' } : event));
    expect(named.events?.slice(3).map(event => event.time)).toEqual(['2026-10-09T09:57:00+09:00', '2026-10-09T09:34:00+09:00', '2026-10-01T14:51:00+09:00']);
    // In a country of several clocks the depot's town gives the clock, else the zone most of the country lives on.
    const american = parse('ZZ123456785US', events.map(event => event.edifact_code === '5007' ? { ...event, depot_name: 'LOS ANGELES' } : event));
    expect(american.events?.slice(3).map(event => event.time)).toEqual(['2026-10-09T09:57:00-07:00', '2026-10-09T09:34:00-04:00', '2026-10-01T14:51:00-04:00']);
    expect(parse('ZZ123456785BR', events.map(event => event.depot_name === 'EXAMPLE CITY' ? { ...event, depot_name: 'SAO PAULO' } : event))
      .events?.slice(3).map(event => event.time)).toEqual(['2026-10-09T09:57:00-03:00', '2026-10-09T09:34:00-03:00', '2026-10-01T14:51:00-03:00']);
    // Without a departure, the origin's leg ends where New Zealand's scans begin.
    expect(parse('ZZ123456785CN', events.filter(event => event.edifact_code !== '5007')).events?.[2]?.time).toBe('2026-10-12T00:07:13Z');
  });

  it("takes back the Auckland clock NZ Post reads a courier parcel's scans at an airport abroad on", () => {
    const scan = (date_time: string, edifact_code: string, status: string, depot_name = '') => ({ date_time, edifact_code, status, depot_name });
    const result = parseNzPost({ success: true, status_code: 1, results: [{ tracking_reference: NUMBER, tracking_events: [
      scan('2026-01-01T05:00:00Z', '997', 'Tracking number allocated to parcel'),
      scan('2026-01-03T03:00:00Z', '6068', 'Handover to airline', 'Guangzhou Baiyun International Apt, China'),
      scan('2026-01-03T11:30:00Z', '6069', 'In transit with airline', 'Guangzhou Baiyun International Apt, China'),
      scan('2026-01-04T03:30:00Z', '6063', 'Flight arrival', 'Auckland, New Zealand'),
    ] }] }, NUMBER);
    // Handed over at 16:00 and gone at 00:30 in Guangzhou, which NZ Post reads as Auckland's hours. Its own scans are as sent.
    expect(result.events?.map(event => event.time)).toEqual(
      ['2026-01-04T03:30:00Z', '2026-01-04T00:30:00+08:00', '2026-01-03T16:00:00+08:00', '2026-01-01T05:00:00Z']);
  });

  it('distinguishes pre-advice, pickup availability, failed attempts and unknown codes', () => {
    for (const code of ['205', '206', '997']) expect(classifyNzPostStatus(code)).toMatchObject({ status: 'pending', stage: 'registered' });
    expect(classifyNzPostStatus('141')).toMatchObject({ status: 'in_transit', stage: 'ready_for_pickup' });
    expect(classifyNzPostStatus('42')).toMatchObject({ status: 'exception', stage: 'failed_attempt' });
    for (const code of ['5214', '5341']) expect(classifyNzPostStatus(code)).toMatchObject({ status: 'in_transit', stage: 'in_transit' });
    expect(classifyNzPostStatus('40')).toEqual({ status: 'in_transit', stage: 'in_transit' });
    expect(classifyNzPostStatus('new-code')).toBeUndefined();
  });

  it('bounds scans, validates required fields and keeps the newest retained events', () => {
    for (const scan of [null, {}, { status: 'Delivered', edifact_code: '22', date_time: 123 }]) {
      const value = payload(); value.results[0].tracking_events.push(scan);
      expect(() => parseNzPost(value, NUMBER)).toThrowError(expect.objectContaining({ kind: 'schema' }));
    }
    const value = payload(); value.results[0].tracking_events = Array.from({ length: 101 }, (_, i) => ({
      status: `Synthetic scan ${i}`, edifact_code: '8', date_time: '',
    }));
    expect(parseNzPost(value, NUMBER).events).toHaveLength(100);
    expect(parseNzPost(value, NUMBER).events?.[0]!.description).toBe('Synthetic scan 100');
    value.results[0].tracking_events = Array(501).fill(value.results[0].tracking_events[0]);
    expect(() => parseNzPost(value, NUMBER)).toThrowError(expect.objectContaining({ kind: 'schema' }));
  });
});

describe('NZ Post courier labels and international mail', () => {
  const LABEL = '0000000000000001ABC001XY';
  const international = () => ({ success: true, status_code: 1, results: [{ tracking_reference: LABEL, tracking_events: [
    { date_time: '2026-01-04T08:00:00Z', status: 'Label created', edifact_code: '5303', depot_name: '(Location Not Available)' },
    { date_time: '2026-01-04T09:00:00Z', status: 'Picked up/Collected', edifact_code: '5000', depot_name: 'Example Post Shop' },
    { date_time: '2026-01-05T09:00:00Z', status: 'International departure', edifact_code: '5007', depot_name: 'EXAMPLE GATEWAY' },
    { date_time: '2026-01-06T09:00:00Z', status: 'In transit with airline', edifact_code: '5283' },
    { date_time: '2026-01-07T09:00:00Z', status: 'With border agency', edifact_code: '5016', depot_name: 'EXAMPLE EMS' },
    { date_time: '2026-01-08T09:00:00Z', status: 'Held for clearance', edifact_code: '5019' },
  ] }] });

  it('tracks the whole courier label, not its digits alone', () => {
    expect(normalizeNzPostNumber(` ${LABEL.toLowerCase()} `)).toBe(LABEL);
    for (const number of [LABEL.slice(0, 16), `${LABEL}1`, '0000000000000001AB1001XY']) {
      expect(() => normalizeNzPostNumber(number)).toThrow(InvalidInputError);
    }
  });

  it('classifies international codes and keeps a held item in customs', () => {
    const result = parseNzPost(international(), LABEL);
    expect(result).toMatchObject({ status: 'in_transit', current_stage: 'customs', last_status_text: 'Held for clearance' });
    expect(result.events?.map(event => event.stage)).toEqual(['customs', 'customs', 'in_transit', 'in_transit', 'accepted', 'registered']);
    expect(result.events?.at(-1)).not.toHaveProperty('location');
    expect(result.events?.at(-2)).toMatchObject({ location: 'Example Post Shop' });
    expect(classifyNzPostStatus('5023')).toEqual({ status: 'in_transit', stage: 'in_transit' });
    // Border clearance pending comes hours before the arrival: the item is on its way until it is presented to the border agency.
    const inbound = 'ZZ123456785CN';
    const presented = parseNzPost({ success: true, status_code: 1, results: [{ tracking_reference: inbound, tracking_events: [
      { date_time: '2026-01-07T21:04:15Z', status: 'Pending border clearance', edifact_code: '5057', depot_name: 'AUCKLAND' },
      { date_time: '2026-01-08T02:17:58Z', status: 'International arrival', edifact_code: '5015', depot_name: 'AUCKLAND' },
      { date_time: '2026-01-08T02:19:37Z', status: 'Presented for border clearance', edifact_code: '5208', depot_name: 'AUCKLAND' },
    ] }] }, inbound);
    expect(presented).toMatchObject({ status: 'in_transit', current_stage: 'customs', last_status_text: 'Presented for border clearance' });
    expect(presented.events?.map(event => event.stage)).toEqual(['customs', 'in_transit', 'in_transit']);
    // It is a note made before the arrival at the office it names: a notice, with no place.
    expect(presented.events?.[2]).toMatchObject({ provider_code: '5057', stage_source: 'none' });
    expect(presented.events?.[2]).not.toHaveProperty('location');
    // The Ministry of Health's Medsafe assessment holds the item in border clearance.
    expect(classifyNzPostStatus('5188')).toEqual({ status: 'in_transit', stage: 'customs' });
    // Presented for border assessment, after that assessment and a second presentation for clearance.
    expect(classifyNzPostStatus('5186')).toEqual({ status: 'in_transit', stage: 'customs' });
    // The codes the tracking page's script labels: assessment, clearance, an import entry, import duty; then an item held for collection.
    for (const code of ['587', '5187', '6008', '585', '6059', '589', '6027', '81', '6060', '596', '597', '6061', '5192', '5370']) {
      expect(classifyNzPostStatus(code), code).toEqual({ status: 'in_transit', stage: 'customs' });
    }
    expect(classifyNzPostStatus('580')).toEqual({ status: 'in_transit', stage: 'ready_for_pickup' });
    expect(classifyNzPostStatus('6908')).toEqual({ status: 'pending', stage: 'registered' });
    // An item for abroad: picked up, at the outbound depot, its flight planned, moved to the next flight, then sent back to its sender.
    expect(['6022', '6057', '6058', '6070', '6043'].map(code => classifyNzPostStatus(code)?.stage))
      .toEqual(['accepted', 'in_transit', 'in_transit', 'in_transit', 'exception']);
    // On its way between two depots, before the courier takes it.
    expect(['5361', '5324'].map(code => classifyNzPostStatus(code)?.stage)).toEqual(['in_transit', 'in_transit']);
    // A carded parcel handed over to an outlet is not yet ready for collection.
    expect(classifyNzPostStatus('144')).toEqual({ status: 'in_transit', stage: 'in_transit' });
  });

  it('reads the scans after an item is returned to origin as its way back', () => {
    const outbound = 'ZZ123456785NZ';
    const scan = (day: string, edifact_code: string, status: string) => ({ date_time: `2026-01-0${day}T02:00:00Z`, status, edifact_code, depot_name: '' });
    const read = (...later: ReturnType<typeof scan>[]) => parseNzPost({ success: true, status_code: 1, results: [{ tracking_reference: outbound, tracking_events: [
      scan('1', '6022', 'Picked up'), scan('2', '6057', 'Arrival at outbound depot'), scan('3', '6043', 'Returned to origin'), ...later] }] }, outbound);
    const back = read(scan('4', '6057', 'Arrival at outbound depot'));
    expect(back).toMatchObject({ status: 'exception', current_stage: 'exception' });
    expect(back.events?.map(event => [event.stage, event.provider_leg])).toEqual([['exception', 'return'], ['exception', undefined],
      ['in_transit', undefined], ['accepted', undefined]]);
    const home = read(scan('4', '6057', 'Arrival at outbound depot'), scan('5', '22', 'Delivered'));
    expect(home).toMatchObject({ status: 'exception', current_stage: 'returned' });
    expect(home).not.toHaveProperty('delivered_at');
  });

  it("keeps the stage of the scan before the receiver's authority to leave, a notice", () => {
    const inbound = 'ZZ123456785CN';
    const notice = { date_time: '2026-01-02T13:48:44Z', status: 'Authority to Leave Parcel', edifact_code: '203', depot_name: '' };
    const result = parseNzPost({ success: true, status_code: 1, results: [{ tracking_reference: inbound, tracking_events: [
      { date_time: '2026-01-01T12:10:10Z', status: 'Tracking number allocated to parcel', edifact_code: '997', depot_name: '' },
      notice,
      { date_time: '2026-01-06T20:26:00Z', status: 'Flight arrival', edifact_code: '6063', depot_name: 'Auckland, New Zealand' },
    ] }] }, inbound);
    expect(result.events?.map(event => [event.provider_code, event.stage, event.stage_source])).toEqual([
      ['6063', 'in_transit', undefined], ['203', 'registered', 'none'], ['997', 'registered', undefined]]);
    // Newest, it keeps the parcel's status from the scan before it.
    const newest = parseNzPost({ success: true, status_code: 1, results: [{ tracking_reference: inbound, tracking_events: [
      { date_time: '2026-01-01T12:10:10Z', status: 'Tracking number allocated to parcel', edifact_code: '997', depot_name: '' }, notice,
    ] }] }, inbound);
    expect(newest).toMatchObject({ status: 'pending', current_stage: 'registered', last_status_text: 'Authority to Leave Parcel' });
    expect(newest.events?.[0]).toMatchObject({ stage: 'registered', stage_source: 'none' });
  });

  it('lets a stored scan take its code\'s stage and lose the placeholder depot in place', () => {
    expect(sameInstantIdentityPolicy('nz-post')).toBeUndefined();
    const policy = sameInstantIdentityPolicy('nz-post', { supportsScanMatching: true });
    expect(policy).toMatchObject({ storedSources: ['nz-post'], requireProviderCode: true, matchEachScan: true, relabelledFrom: 'Pacific/Auckland' });
    const stored = { stage: 'in_transit', description: 'With border agency', location: 'EXAMPLE EMS', providerCode: '5016' };
    const incoming = { ...stored, stage: 'customs', description: ' with border agency ' };
    expect(policy?.matches?.(incoming, stored)).toBe(true);
    const placeholder = { stage: 'registered', description: 'Label created', location: '(Location Not Available)', providerCode: '5303' };
    expect(policy?.matches?.({ ...placeholder, location: '' }, placeholder)).toBe(true);
    for (const different of [{ ...stored, location: 'ANOTHER DEPOT' }, { ...stored, providerCode: '5019' },
      { ...stored, description: 'Held for clearance' }, { ...stored, location: '' }]) {
      expect(policy?.matches?.(incoming, different)).toBe(false);
    }
    expect(policy?.matches?.({ ...incoming, providerCode: '' }, { ...stored, providerCode: '' })).toBe(false);
  });
});

describe('NZ Post bounded anonymous transport', () => {
  it('uses one no-store GET and recognizes only evidenced history or absence', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValueOnce(new Response(JSON.stringify(payload())))
      .mockResolvedValueOnce(new Response(JSON.stringify(absent())));
    const instance = adapter({ fetcher, trawl: null, browserExecutablePath: null, env: {}, recorder: NOOP_RECORDER });
    await expect(instance.recognize!('123')).resolves.toEqual({ known: false });
    await expect(instance.recognize!(NUMBER)).resolves.toEqual({ known: true, lastActivityAt: '2026-01-06T12:00:00.000Z', finished: true });
    await expect(instance.recognize!(NUMBER)).resolves.toEqual({ known: false });
    const [url, init] = fetcher.mock.calls[0]!;
    expect(String(url)).toBe(`https://tools.nzpost.co.nz/tracking/api/parceltrack/parcels?tracking_reference=${NUMBER}`);
    expect(init).toMatchObject({ cache: 'no-store', redirect: 'error' });
    expect(init?.signal).toBeInstanceOf(AbortSignal);
    const headers = new Headers(init?.headers);
    expect(headers.has('Authorization')).toBe(false); expect(headers.has('Cookie')).toBe(false);
    expect(normalizeNzPostNumber('rr 000000005 nz')).toBe('RR000000005NZ');
  });

  it.each([[404, 'transport'], [410, 'transport'], [403, 'challenge'], [429, 'rate_limited'], [503, 'maintenance']])(
    'does not turn HTTP %s into parcel absence', async (status, kind) => {
      const fetcher = vi.fn<typeof fetch>().mockResolvedValue(new Response('unavailable', { status: Number(status) }));
      await expect(new NzPostTracker({ fetcher }).fetch(NUMBER)).rejects.toMatchObject({ kind });
      expect(fetcher).toHaveBeenCalledOnce();
    });

  it('rejects invalid inputs before I/O and bounds response bytes and cancellation', async () => {
    const fetcher = vi.fn<typeof fetch>();
    for (const number of ['123', 'RR000000006NZ', `${NUMBER}&private=value`]) {
      expect(() => new NzPostTracker({ fetcher }).fetch(number)).toThrow(InvalidInputError);
    }
    await expect(new NzPostTracker({ fetcher }).fetch(NUMBER, { signal: AbortSignal.abort() })).rejects.toThrow();
    expect(fetcher).not.toHaveBeenCalled();
    const huge = vi.fn<typeof fetch>().mockResolvedValue(new Response('x'.repeat(1_000_001)));
    await expect(new NzPostTracker({ fetcher: huge }).fetch(NUMBER)).rejects.toThrow('unexpectedly large');
    const malformed = vi.fn<typeof fetch>().mockResolvedValue(new Response('<html>Unavailable</html>'));
    await expect(new NzPostTracker({ fetcher: malformed }).fetch(NUMBER)).rejects.toMatchObject({ kind: 'schema' });
  });
});

describe('NZ Post twenty-digit recognition', () => {
  it('asks NZ Post about twenty digits only for a lookup from New Zealand', () => {
    const asked = (countryHint?: string) => recognitionCandidates('00793535000019932011', { countryHint }).map((row) => row.carrier);
    expect(asked('NZ')).toContain('nz-post');
    for (const countryHint of ['AU', 'PL', 'US', undefined]) expect(asked(countryHint), countryHint).not.toContain('nz-post');
  });
});
