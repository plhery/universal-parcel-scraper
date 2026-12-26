import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { sameInstantIdentityPolicy } from '../../core/catalog/eventIdentity.js';
import { deliveryHandoff } from '../../core/catalog/handoff.js';
import {
  ChallengeError, IndeterminateError, InvalidInputError, NoHistoryError, NotFoundError, SchemaError, TransportError,
} from '../../core/errors/index.js';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { viewerText } from '../../testing/viewerText.js';
import {
  HualeiTracker, hualeiPartner, hualeiScanText, normalizeHualeiNumber, parseHualeiPage, parseHualeiTrack, type HualeiRow, type HualeiTenant,
} from './hualei.js';
import { hualeiPlace, hualeiShownPlace, hualeiShownWording, hualeiSignatory, hualeiWording } from './text.js';
import { hualeiGofoClock } from './gofo-rows.js';
import { hualeiIdentityPolicy } from './identity.js';
import { hualeiLeftAt, hualeiRoundEstimate } from './usps-rows.js';
import { XINGHE_FREIGHT } from '../xinghe-freight/parser.js';
import { GZYL } from './parser.js';

const NUMBER = 'GZTEST00000001';
// Noon in Beijing on the fixtures' last day: their last row is still ahead.
const READ_AT = Date.parse('2026-03-06T04:00:00Z');
type Reply = ReturnType<typeof JSON.parse>;
const fixture = (name: string): Reply => JSON.parse(readFileSync(new URL(`./fixtures/${name}.json`, import.meta.url), 'utf8'));
const page = (name: string) => readFileSync(new URL(`./fixtures/${name}.html`, import.meta.url), 'utf8');
/** The track fixture's record, changed in place by `change`. */
const edited = (change: (record: Reply) => void): Reply => {
  const payload = fixture('track');
  change(payload[0].data[0]);
  return payload;
};
const row = (track_date: string, track_content: string, track_location = '', track_kind = '') => ({ track_date, track_content, track_location, track_kind });
const json = (body: unknown, status = 200, headers: Record<string, string> = {}) => new Response(JSON.stringify(body),
  { status, headers: { 'Content-Type': 'text/html;charset=UTF-8', ...headers } });
const html = (body: string, status = 200) => new Response(body, { status, headers: { 'Content-Type': 'text/html;charset=UTF-8' } });
const ascii = (text: string) => [...new TextEncoder().encode(text)];

describe('Hualei numbers', () => {
  it('sends a number or reference as written, upper case and dashes included', () => {
    expect(normalizeHualeiNumber(' gz test-00001 ', 'GZYL')).toBe('GZTEST-00001');
    expect(normalizeHualeiNumber('SHOP-REF-0001', 'GZYL')).toBe('SHOP-REF-0001');
    // A comma would ask for several numbers at once.
    for (const raw of ['GZ1,GZ2', 'SHORT', 'A'.repeat(41), 'GZ.TEST.0001', 'GZ--TEST0001', '-GZTEST0001', 'GZTEST0001-', `${'A'.repeat(65)}`]) {
      expect(() => normalizeHualeiNumber(raw, 'GZYL'), raw).toThrow(InvalidInputError);
    }
  });
});

describe('Hualei track interface', () => {
  it('binds the record to the number asked in any of its own fields', () => {
    for (const asked of [NUMBER, 'SHOP-REF-0001', 'GZYL-TEST000001']) {
      expect(parseHualeiTrack(fixture('track'), asked, GZYL, READ_AT), asked).toMatchObject({ status: 'in_transit' });
    }
    // The tracking number is the order's own when the lookup used another.
    expect(parseHualeiTrack(fixture('track'), 'SHOP-REF-0001', GZYL, READ_AT)?.canonical_tracking_number).toBe(NUMBER);
    expect(parseHualeiTrack(fixture('track'), NUMBER, GZYL, READ_AT)?.canonical_tracking_number).toBeUndefined();
    expect(() => parseHualeiTrack(fixture('track'), 'GZTEST00000009', GZYL, READ_AT)).toThrow(IndeterminateError);
    // A record that carries the number only in another field, or within one, is no answer; the error names the fields.
    const moved = fixture('track');
    Object.assign(moved[0].data[0], { trackingNumber: `${NUMBER}-1`, customerOrderNumber: NUMBER.toLowerCase() });
    expect(() => parseHualeiTrack(moved, NUMBER, GZYL, READ_AT))
      .toThrow(`GZYL answered with another shipment; its trackingNumber, customerOrderNumber holds the number`);
    // A child parcel's number, in its list.
    const child = fixture('track');
    Object.assign(child[0].data[0], { trackingNumber: 'GZTEST00000002', childrenTrackDetails: [{ trackingNumber: NUMBER }] });
    expect(() => parseHualeiTrack(child, NUMBER, GZYL, READ_AT))
      .toThrow(/^GZYL answered with another shipment; its childrenTrackDetails holds the number$/);
    // Otherwise the shapes of the record's own numbers, without their characters.
    expect(() => parseHualeiTrack(fixture('track'), 'GZTEST00000009', GZYL, READ_AT)).toThrow(new RegExp('^GZYL answered with another shipment; '
      + 'its numbers read trackingNumber A6D8, referenceNumber A7D4, business_seqinvoicecode A8D6$'));
    // Or a shorter form of it, eight characters or more.
    const shorter = fixture('track');
    Object.assign(shorter[0].data[0], { trackingNumber: 'OTHER0001', customerOrderNumber: NUMBER.slice(2, 10), referenceNumber: NUMBER.slice(0, 7) });
    expect(() => parseHualeiTrack(shorter, NUMBER, GZYL, READ_AT))
      .toThrow(/^GZYL answered with another shipment; its customerOrderNumber holds part of the number$/);
    // Two orders that share a reference are no answer.
    const shared = fixture('track');
    shared[0].data.push({ ...shared[0].data[0], trackingNumber: 'GZTEST00000002' });
    expect(() => parseHualeiTrack(shared, 'SHOP-REF-0001', GZYL, READ_AT)).toThrow('several shipments');
    // The same order twice is still one.
    const twice = fixture('track');
    twice[0].data.push(twice[0].data[0]);
    expect(parseHualeiTrack(twice, NUMBER, GZYL, READ_AT)?.events).toHaveLength(6);
  });

  it('tells its no-row answer from other refusals and from a changed reply', () => {
    expect(parseHualeiTrack(fixture('no-track'), NUMBER, GZYL, READ_AT)).toBeNull();
    // The answer for an empty number, and any other refusal, is no answer about the parcel.
    expect(() => parseHualeiTrack([{ ack: 'false', message: '单号为空，禁止查询轨迹' }], NUMBER, GZYL, READ_AT)).toThrow(IndeterminateError);
    for (const payload of [{}, [], [{ ack: 'true', data: [] }], [{ ack: 'true' }], [{ ack: true, data: [{}] }], fixture('track').concat(fixture('track')),
      edited((record) => { record.trackDetails = 'none'; }), edited((record) => { record.trackingNumber = 7; }),
      edited((record) => { record.trackDetails[0].track_date = '2026-03-01 24:00:00'; }),
      edited((record) => { record.trackDetails[0].track_date = '2026-02-30 10:00:00'; }),
      edited((record) => { record.trackDetails[0] = 'row'; })]) {
      expect(() => parseHualeiTrack(payload, NUMBER, GZYL, READ_AT), JSON.stringify(payload).slice(0, 80)).toThrow(SchemaError);
    }
  });

  it('reads a lone record that only echoes the number as its reference as the no-row answer, which the page settles', async () => {
    // Some tenants answer an unknown number so: every field empty but the reference, which repeats the number asked.
    const echo = (change: (record: Reply) => void = () => {}): Reply => {
      const payload = fixture('track');
      const record = payload[0].data[0];
      for (const key of Object.keys(record)) record[key] = Array.isArray(record[key]) ? [] : typeof record[key] === 'string' ? '' : null;
      record.referenceNumber = 'notfound000001';
      change(record);
      return payload;
    };
    expect(parseHualeiTrack(echo(), 'NOTFOUND000001', GZYL, READ_AT)).toBeNull();
    expect(parseHualeiTrack(echo((record) => { delete record.trackDetails; delete record.businessId; }), 'NOTFOUND000001', GZYL, READ_AT)).toBeNull();
    const fetcher = vi.fn<typeof fetch>().mockResolvedValueOnce(json(echo())).mockResolvedValueOnce(html(page('page-unknown')));
    await expect(new HualeiTracker(GZYL, { fetcher, recorder: NOOP_RECORDER }).fetch('NOTFOUND000001')).rejects.toBeInstanceOf(NotFoundError);
    expect(fetcher).toHaveBeenCalledTimes(2);
    // An order id, another of its numbers or a row makes it an order the tenant holds, and an echo of another number is no answer.
    expect(() => parseHualeiTrack(echo((record) => { record.businessId = '1001'; }), 'NOTFOUND000001', GZYL, READ_AT)).toThrow(NoHistoryError);
    expect(() => parseHualeiTrack(echo((record) => { record.business_seqinvoicecode = 'GZTEST00000002'; }), 'NOTFOUND000001', GZYL, READ_AT))
      .toThrow(NoHistoryError);
    expect(parseHualeiTrack(echo((record) => { record.trackDetails = fixture('track')[0].data[0].trackDetails; }), 'NOTFOUND000001', GZYL, READ_AT))
      .toMatchObject({ status: 'in_transit' });
    expect(() => parseHualeiTrack(echo(), 'NOTFOUND000009', GZYL, READ_AT)).toThrow(IndeterminateError);
    const twice = echo();
    twice[0].data.push(twice[0].data[0]);
    expect(() => parseHualeiTrack(twice, 'NOTFOUND000001', GZYL, READ_AT)).toThrow(NoHistoryError);
  });

  it('holds back rows written ahead of the lookup on the trackers’ clock, and reads the recipient without the sender', () => {
    const result = parseHualeiTrack(fixture('track'), NUMBER, GZYL, READ_AT)!;
    expect(result.events!.map((event) => event.time)).not.toContain('2026-03-06T15:10:42+08:00');
    expect(result).toMatchObject({ last_update: '2026-03-05T09:31:20+08:00', current_stage: 'customs' });
    // An hour later in Beijing, the row is due.
    expect(parseHualeiTrack(fixture('track'), NUMBER, GZYL, Date.parse('2026-03-06T07:11:00Z'))?.last_update).toBe('2026-03-06T15:10:42+08:00');
    // An order whose every row is ahead has nothing to show yet.
    expect(() => parseHualeiTrack(fixture('track'), NUMBER, GZYL, Date.parse('2026-03-01T12:00:00Z'))).toThrow(NoHistoryError);
    expect(result).toMatchObject({ receiver_name: 'Synthetic Recipient', receiver_address: '1 Example Street, 0000' });
    const text = JSON.stringify(result);
    for (const value of ['Synthetic Shop', 'TEST01', '0.250', 'SHOP-REF-0001', 'GZYL-TEST000001', '转运中']) {
      expect(text, value).not.toContain(value);
    }
  });

  it('reads a row the platform wrote again an hour off, after a clock change, once, as first written', () => {
    const airport = (record: Reply) => record.trackDetails.find((row: Reply) => row.track_content === 'Item arrives at destination airport');
    const rewritten = (written: string, clock = '2026-03-04 15:40:05') => edited((record) => {
      for (const row of record.trackDetails) row.track_createdate = row.track_date;
      record.trackDetails.unshift({ ...airport(record), track_date: clock, track_createdate: written });
    });
    // On a tenant whose rows are written as they happen, as meso-global's DHL rows.
    const times = (payload: Reply) => parseHualeiTrack(payload, NUMBER, { ...GZYL, oneBatch: undefined }, READ_AT)!.events!
      .filter((event) => event.description === 'Item arrives at destination airport').map((event) => event.time);
    expect(times(rewritten('2026-03-05 20:00:00'))).toEqual(['2026-03-04T14:40:05+08:00']);
    // Writes on the same afternoon do not establish a later import.
    expect(times(rewritten('2026-03-04 14:00:00'))).toHaveLength(2);
    // Two separate movements, each written seconds after its scan.
    expect(times(rewritten('2026-03-04 15:40:20'))).toHaveLength(2);
    // Two hours off, or without the time it was written, it is another scan.
    expect(times(rewritten('2026-03-05 20:00:00', '2026-03-04 16:40:05'))).toHaveLength(2);
    expect(times(edited((record) => { record.trackDetails.unshift({ ...airport(record), track_date: '2026-03-04 15:40:05', track_createdate: '' }); }))).toHaveLength(2);
  });

  it('holds back a timeline written ahead: a row written well before its own clock is no scan', () => {
    // The order's whole script, written at its creation; its delivery row, when it has one, came on its day.
    const script = (delivery?: string) => edited((record) => {
      for (const row of record.trackDetails) row.track_createdate = '2026-03-01 18:00:00';
      if (delivery) record.trackDetails.unshift({ ...record.trackDetails[0], track_content: 'Delivered', track_date: '2026-03-07 10:00:00', track_createdate: delivery });
    });
    const after = Date.parse('2026-03-10T00:00:00Z');
    // The first row, dated four hours after the script it was written with, is kept, on Beijing's clock too; the rest, a day and more ahead, are not.
    expect(parseHualeiTrack(script(), NUMBER, GZYL, after)?.events?.map((event) => event.description)).toEqual(['Order information received']);
    // Beside the rows kept, those written ahead are named too.
    expect(parseHualeiTrack(script(), NUMBER, GZYL, after)?.written_ahead).toEqual(expect.arrayContaining(['2026-03-06T15:10:42+08:00']));
    expect(parseHualeiTrack(fixture('track'), NUMBER, GZYL, after)).not.toHaveProperty('written_ahead');
    // Where the delivery row is no script's, it came with the delivery.
    const unscripted = { ...GZYL, scriptedDelivery: undefined, oneBatch: undefined };
    expect(parseHualeiTrack(script('2026-03-07 18:30:00'), NUMBER, unscripted, after)).toMatchObject({ current_stage: 'delivered',
      events: [expect.objectContaining({ description: 'Delivered' }), expect.objectContaining({ description: 'Order information received' })] });
    // A destination clock up to twelve hours ahead of the platform's is still a scan written as it happened.
    expect(parseHualeiTrack(script('2026-03-06 22:00:00'), NUMBER, unscripted, after)).toMatchObject({ current_stage: 'delivered' });
    expect(parseHualeiTrack(script('2026-03-02 10:00:00'), NUMBER, unscripted, after)).toMatchObject({ current_stage: 'registered' });
    // A row written in the same second as the script, more than six hours before its own clock, is the script's too.
    const batch = edited((record) => { for (const row of record.trackDetails) row.track_createdate = '2026-03-01 12:00:00'; });
    expect(() => parseHualeiTrack(batch, NUMBER, unscripted, after)).toThrow(expect.objectContaining({ name: 'NoHistoryError', reason: 'written_ahead',
      writtenAhead: expect.arrayContaining(['2026-03-01T22:36:51+08:00']) }));
    // A tenant whose whole feed is the script keeps the order's registration from it.
    expect(parseHualeiTrack(batch, NUMBER, GZYL, after)?.events?.map((event) => event.description)).toEqual(['Order information received']);
    // Written alone, a row less than twelve hours before its own clock stands.
    const alone = edited((record) => { for (const row of record.trackDetails) row.track_createdate = ''; record.trackDetails.at(-1).track_createdate = '2026-03-01 12:00:00'; });
    expect(parseHualeiTrack(alone, NUMBER, GZYL, after)?.events).toHaveLength(7);
    // An order whose every row was written ahead names their clocks, so that a provider's copies of them are no scans either.
    const scripted = edited((record) => { for (const row of record.trackDetails) row.track_createdate = '2026-03-01 08:00:00'; });
    expect(() => parseHualeiTrack(scripted, NUMBER, unscripted, after)).toThrow(expect.objectContaining({ name: 'NoHistoryError', reason: 'written_ahead',
      writtenAhead: expect.arrayContaining(['2026-03-01T22:36:51+08:00', '2026-03-06T15:10:42+08:00']) }));
    expect(() => parseHualeiTrack(scripted, NUMBER, { ...unscripted, wallClocks: true }, after)).toThrow(expect.objectContaining({
      writtenAhead: expect.arrayContaining(['2026-03-01T22:36:51']) }));
    expect(() => parseHualeiTrack(fixture('track'), NUMBER, GZYL, Date.parse('2026-03-01T12:00:00Z'))).toThrow(expect.objectContaining({ writtenAhead: undefined }));
    // A creation time it cannot read is no evidence either way.
    for (const unread of ['soon', 7, null]) {
      expect(parseHualeiTrack(edited((record) => { for (const row of record.trackDetails) row.track_createdate = unread; }), NUMBER, GZYL, after)?.events).toHaveLength(7);
    }
  });

  it('holds back every row of a one-batch script but the order’s registration, however soon its clock', () => {
    const after = Date.parse('2026-03-10T00:00:00Z');
    const descriptions = (payload: Reply, tenant = GZYL, readAt = after) => parseHualeiTrack(payload, NUMBER, tenant, readAt)?.events?.map((event) => event.description);
    const scanned = { ...GZYL, oneBatch: undefined };
    // The script written a day after the order's clock: the receiving row it dates three hours after its writing is the script's.
    const late = edited((record) => { for (const row of record.trackDetails) row.track_createdate = '2026-03-02 12:00:00'; });
    expect(descriptions(late)).toEqual(['Order information received']);
    expect(parseHualeiTrack(late, NUMBER, GZYL, after)).toMatchObject({ current_stage: 'registered',
      written_ahead: expect.arrayContaining(['2026-03-02T15:07:14+08:00']),
      planned_events: expect.arrayContaining([expect.objectContaining({ description: 'Arrive at the cross border receiving point' })]) });
    expect(descriptions(late, XINGHE_FREIGHT)).toEqual(['Order information received']);
    // A registration written more than twelve hours ahead is held back with the script until its clock, and shown from then on.
    const early = edited((record) => { for (const row of record.trackDetails) row.track_createdate = '2026-03-01 08:00:00'; });
    for (const tenant of [GZYL, XINGHE_FREIGHT]) {
      expect(() => parseHualeiTrack(early, NUMBER, tenant, Date.parse('2026-03-01T14:36:50Z'))).toThrow(expect.objectContaining({ name: 'NoHistoryError',
        reason: 'written_ahead', writtenAhead: expect.arrayContaining(['2026-03-01T22:36:51+08:00']) }));
      const due = parseHualeiTrack(early, NUMBER, tenant, Date.parse('2026-03-01T14:36:51Z'))!;
      expect(due).toMatchObject({ current_stage: 'registered', last_status_text: 'Order information received', last_update: '2026-03-01T22:36:51+08:00' });
      expect(due.events).toHaveLength(1);
      expect(due.written_ahead).toHaveLength(6);
      expect(due.written_ahead).not.toContain('2026-03-01T22:36:51+08:00');
    }
    // A tenant that writes its scans as they happen keeps a row written less than six hours ahead.
    expect(descriptions(late, scanned)).toEqual(['Arrive at the cross border receiving point', 'Order information received']);
    // A script with no registration row has nothing to show, its first row three hours ahead of its writing included.
    const unregistered = edited((record) => {
      for (const row of record.trackDetails) row.track_createdate = '2026-03-01 19:30:00';
      record.trackDetails.at(-1).track_content = 'Sample Processing Center has received it';
    });
    expect(() => parseHualeiTrack(unregistered, NUMBER, GZYL, after)).toThrow(expect.objectContaining({ name: 'NoHistoryError', reason: 'written_ahead',
      writtenAhead: expect.arrayContaining(['2026-03-01T22:36:51+08:00']) }));
    // Before any row of the script is twelve hours ahead, its second is known by a row half an hour ahead.
    const fresh = edited((record) => {
      record.trackDetails = record.trackDetails.slice(-2);
      for (const row of record.trackDetails) row.track_createdate = '2026-03-02 14:00:00';
    });
    expect(descriptions(fresh, GZYL, Date.parse('2026-03-02T08:00:00Z'))).toEqual(['Order information received']);
    expect(descriptions(fresh, scanned, Date.parse('2026-03-02T08:00:00Z'))).toEqual(['Arrive at the cross border receiving point', 'Order information received']);
    // A second whose rows are not ahead of their clocks is no script's: rows written later, as they happened, stay.
    const followed = edited((record) => {
      for (const row of record.trackDetails) row.track_createdate = row.track_date;
      for (const row of record.trackDetails.slice(-2)) row.track_createdate = '2026-03-02 14:00:00';
    });
    expect(descriptions(followed)).toEqual(['The import customs keep it for inspection', 'local carrier Agent Import customs clearance', 'Item arrives at destination airport',
      'Departing from the airport', 'Goods leave the operation center', 'Order information received']);
    expect(descriptions(fixture('track'))).toHaveLength(7);
    // The whole script written in one second days after the clocks it dates is no scans' either.
    const backfilled = edited((record) => { for (const row of record.trackDetails) row.track_createdate = '2026-03-09 22:41:56'; });
    expect(descriptions(backfilled)).toEqual(['Order information received']);
    expect(parseHualeiTrack(backfilled, NUMBER, GZYL, after)).toMatchObject({ current_stage: 'registered',
      written_ahead: expect.arrayContaining(['2026-03-06T15:10:42+08:00']) });
    expect(descriptions(backfilled, XINGHE_FREIGHT)).toEqual(['Order information received']);
    expect(descriptions(backfilled, scanned)).toHaveLength(7);
    // Rows written together after the clocks they date, within a day of each other, stay.
    const caughtUp = edited((record) => {
      for (const row of record.trackDetails) row.track_createdate = row.track_date;
      for (const row of record.trackDetails.slice(3, 5)) row.track_createdate = '2026-03-03 18:00:00';
    });
    expect(descriptions(caughtUp)).toHaveLength(7);
    // A creation time it cannot read is no evidence either way.
    expect(descriptions(edited((record) => { for (const row of record.trackDetails) row.track_createdate = ''; }))).toHaveLength(7);
  });

  it('holds back a whole record written in one second with its delivery, for a tenant that writes such scripts', () => {
    const after = Date.parse('2026-03-20T00:00:00Z');
    const scripting: HualeiTenant = { ...GZYL, scriptedDelivery: undefined, oneBatch: undefined, scriptedRecord: true };
    // Every row in one second after the days they date, a delivery on top; `change` edits the record then.
    const record = (change: (record: Reply) => void = () => {}) => edited((entry) => {
      entry.trackDetails.unshift({ ...entry.trackDetails[0], track_content: 'Delivered', track_date: '2026-03-07 10:00:00' });
      for (const row of entry.trackDetails) row.track_createdate = '2026-03-09 22:41:56';
      change(entry);
    });
    expect(() => parseHualeiTrack(record(), NUMBER, scripting, after)).toThrow(expect.objectContaining({ name: 'NoHistoryError', reason: 'written_ahead',
      writtenAhead: expect.arrayContaining(['2026-03-01T22:36:51+08:00', '2026-03-07T10:00:00+08:00']) }));
    // Another tenant's is read as its scans.
    expect(parseHualeiTrack(record(), NUMBER, { ...scripting, scriptedRecord: undefined }, after)).toMatchObject({ current_stage: 'delivered' });
    // Without a delivery, with a row of another second or an unknown one, or within a day, the rows stand.
    for (const [change, count] of [[(entry: Reply) => { entry.trackDetails.shift(); }, 7],
      [(entry: Reply) => { entry.trackDetails[0].track_createdate = '2026-03-09 22:41:57'; }, 8],
      [(entry: Reply) => { entry.trackDetails[3].track_createdate = ''; }, 8],
      [(entry: Reply) => { entry.trackDetails.forEach((row: Reply, index: number) => { row.track_date = `2026-03-07 1${7 - index}:00:00`; }); }, 8]] as const) {
      expect(parseHualeiTrack(record(change), NUMBER, scripting, after)?.events).toHaveLength(count);
    }
  });

  it("holds back the delivery row GZYL's script ends in, written on its day, and names its clock", () => {
    const after = Date.parse('2026-03-10T00:00:00Z');
    // The script written at the order's creation, then its delivery row, in the evening of its day.
    const scripted = edited((record) => {
      for (const row of record.trackDetails) row.track_createdate = '2026-03-01 18:00:00';
      record.trackDetails.unshift({ ...record.trackDetails[0], track_content: 'Delivered Sampletown', track_date: '2026-03-07 10:00:00',
        track_createdate: '2026-03-07 22:20:00' });
    });
    const result = parseHualeiTrack(scripted, NUMBER, GZYL, after)!;
    expect(result).toMatchObject({ current_stage: 'registered', last_update: '2026-03-01T22:36:51+08:00' });
    expect(result.events!.map((event) => event.description)).toEqual(['Order information received']);
    // Named with the rows written ahead, so that a provider's copy of it is set aside too.
    expect(result.written_ahead).toEqual(expect.arrayContaining(['2026-03-07T10:00:00+08:00', '2026-03-06T15:10:42+08:00']));
    // Xinghe Freight tracks on GZYL's tenant, whose script it is.
    expect(parseHualeiTrack(scripted, NUMBER, XINGHE_FREIGHT, after)).toMatchObject({ current_stage: 'registered' });
    // On a record whose rows were written as they happened, a delivery row is a scan.
    const live = edited((record) => {
      record.trackDetails.unshift({ ...record.trackDetails[0], track_content: 'Delivered Sampletown', track_date: '2026-03-07 10:00:00',
        track_createdate: '2026-03-07 22:20:00' });
    });
    expect(parseHualeiTrack(live, NUMBER, GZYL, after)).toMatchObject({ current_stage: 'delivered', last_update: '2026-03-07T10:00:00+08:00',
      delivered_at: '2026-03-07T10:00:00+08:00' });
    expect(parseHualeiTrack(live, NUMBER, GZYL, after)).not.toHaveProperty('written_ahead');
  });

  it("reads the town GZYL writes after a delivery's postcode as its place", () => {
    const after = Date.parse('2026-03-10T00:00:00Z');
    const live = edited((record) => {
      record.trackDetails.unshift({ ...record.trackDetails[0], track_content: 'Delivered 00000 Sampletown', track_date: '2026-03-07 10:00:00',
        track_createdate: '2026-03-07 22:20:00' });
    });
    expect(parseHualeiTrack(live, NUMBER, GZYL, after)).toMatchObject({ current_stage: 'delivered', last_status_text: 'Delivered',
      events: expect.arrayContaining([expect.objectContaining({ description: 'Delivered', location: 'Sampletown, 00000', stage: 'delivered' })]) });
  });

  it('names the courier a copied sentence gives for the round, and none for a parcel that went back', () => {
    const read = (...rows: [string, string][]) => parseHualeiTrack(edited((record) => {
      record.trackDetails.unshift(...rows.map(([content, day]) => ({ ...record.trackDetails[0], track_content: content, track_date: `${day} 10:00:00`, track_createdate: `${day} 22:20:00` })));
    }), NUMBER, { ...GZYL, split: undefined, stage: (_code, wording) => (/camino a tu domicilio/i.test(wording) ? 'out_for_delivery' : /^returned/i.test(wording) ? 'returned' : 'in_transit') }, Date.parse('2026-03-12T00:00:00Z'))!;
    const round = (name: string): [string, string] => [`【Villa Uno】【SITE-Sur.pdv】El mensajero de J&T Express ${name} está en camino a tu domicilio. Si requieres mayor información, contáctanos al 5500000000`, '2026-03-07'];
    const named = read(round('Ana Ejemplo'));
    expect(named).toMatchObject({ current_stage: 'out_for_delivery', courier_name: 'Ana Ejemplo' });
    // The number after the sentence is the help line's.
    expect(named).not.toHaveProperty('courier_phone');
    expect(viewerText(named)).not.toContain('Ana Ejemplo');
    // Some copies have the site's code in the name's place.
    expect(read(round('OTRO1-DPA.pcp'))).not.toHaveProperty('courier_name');
    expect(read(['Returned to sender', '2026-03-09'], round('Ana Ejemplo'))).not.toHaveProperty('courier_name');
  });

  it('names who signed a delivered parcel, from the row, its wording or the record', () => {
    const after = Date.parse('2026-03-10T00:00:00Z');
    const XS = { ...GZYL, stage: (_code: string | null, wording: string) => (/^delivered/i.test(wording) ? 'delivered' as const : 'in_transit' as const), split: undefined };
    const signed = (content: string, person: string, recordPerson = '') => parseHualeiTrack(edited((record) => {
      record.trackSignperson = recordPerson;
      record.trackDetails.unshift({ ...record.trackDetails[0], track_content: content, track_location: 'EXAMPLETOWN 99999', track_date: '2026-03-07 10:00:00',
        track_createdate: '2026-03-07 22:20:00', track_signperson: person });
    }), NUMBER, XS, after)!;
    expect(signed('Delivered', 'Jane Example').signed_by).toBe('Jane Example');
    expect(signed('Delivered', '', 'Reception').signed_by).toBe('Reception');
    // The map reads the wording without the signatory; the scan shows it.
    const worded = signed('Delivered, signed by Jane Example', '');
    expect(worded).toMatchObject({ signed_by: 'Jane Example', last_status_text: 'Delivered, signed by Jane Example' });
    expect(viewerText(worded)).not.toContain('Jane Example');
    expect(worded.events![0]).toMatchObject({ description: 'Delivered, signed by Jane Example', location: 'EXAMPLETOWN, 99999', stage: 'delivered' });
    // A word or a number names nobody, and nobody signs before the delivery.
    for (const mark of ['OK', 'OK.', '.OK', '已签收', '1234', '']) expect(signed('Delivered', mark), mark).not.toHaveProperty('signed_by');
    expect(signed('Out for delivery', 'Jane Example')).not.toHaveProperty('signed_by');
    // Who signed an earlier delivery, as at the line's warehouse, is not who took the parcel after it moved on.
    const again = parseHualeiTrack(edited((record) => {
      const row = (track_content: string, hour: string, track_signperson = '') => ({ ...record.trackDetails[0], track_content, track_signperson,
        track_date: `2026-03-07 ${hour}:00:00`, track_createdate: `2026-03-07 ${hour}:20:00` });
      record.trackDetails.unshift(row('Delivered', '12'), row('Departed', '11'), row('Delivered', '10', 'Jane Example'));
    }), NUMBER, XS, after)!;
    expect(again.events!.slice(0, 3).map((event) => event.stage)).toEqual(['delivered', 'in_transit', 'delivered']);
    expect(again).not.toHaveProperty('signed_by');
    // English shown for the row's wording leaves the whole wording beside it.
    const chinese = parseHualeiTrack(edited((record) => {
      record.trackDetails.unshift({ ...record.trackDetails[0], track_content: 'Delivered，签收人：测试', track_date: '2026-03-07 10:00:00', track_createdate: '2026-03-07 22:20:00' });
    }), NUMBER, { ...XS, english: (_code, wording) => (wording === 'delivered' ? 'Delivered.' : undefined) }, after)!;
    expect(chinese.signed_by).toBe('测试');
    expect(chinese.events![0]).toMatchObject({ description: 'Delivered.', original_description: 'Delivered，签收人：测试' });
  });

  it('keeps when the platform wrote each row, which only the track interface says', () => {
    const late = edited((record) => { for (const row of record.trackDetails) row.track_createdate = '2026-03-05 18:00:00'; });
    const events = parseHualeiTrack(late, NUMBER, GZYL, READ_AT)!.events!;
    expect(events.map((event) => event.written_at)).toEqual(events.map(() => '2026-03-05T18:00:00+08:00'));
    // A creation time it cannot read, or the page, which shows none, leaves the scans without one.
    const unread = edited((record) => { for (const row of record.trackDetails) row.track_createdate = 'soon'; });
    expect(parseHualeiTrack(unread, NUMBER, GZYL, READ_AT)!.events!.some((event) => 'written_at' in event)).toBe(false);
    expect(parseHualeiPage(page('page'), NUMBER, GZYL, READ_AT).events!.some((event) => 'written_at' in event)).toBe(false);
  });

  it('counts identical rows once, keeps the reply’s order on one clock, and bounds the history', () => {
    const repeated = edited((record) => {
      record.trackDetails = [row('2026-03-03 10:00:00', 'Second'), row('2026-03-03 10:00:00', 'First'), row('2026-03-03 10:00:00', 'Second')];
    });
    expect(parseHualeiTrack(repeated, NUMBER, GZYL, READ_AT)?.events?.map((event) => event.description)).toEqual(['Second', 'First']);
    const long = edited((record) => {
      record.trackDetails = Array.from({ length: 120 }, (_, index) => row(`2026-03-0${1 + Math.floor(index / 60)} 10:${String(index % 60).padStart(2, '0')}:00`, `Row ${index}`));
    });
    const result = parseHualeiTrack(long, NUMBER, GZYL, READ_AT)!;
    expect(result.events).toHaveLength(100);
    expect(result.history_truncated).toBe(true);
    expect(() => parseHualeiTrack(edited((record) => { record.trackDetails = Array.from({ length: 501 }, () => row('2026-03-01 10:00:00', 'Row')); }),
      NUMBER, GZYL, READ_AT)).toThrow(SchemaError);
  });

  it('reads each row on the clock its tenant gives it, and counts a row the tenant says repeats another once', () => {
    const tenant = {
      ...GZYL, repeats: (wording: string, other: string) => wording.endsWith(`, ${other}`),
      clock: ({ clock }: HualeiRow) => (clock.endsWith(' 00:00:00') ? 'day' as const : clock.endsWith(':00') ? 'wall' as const : 'platform' as const),
    };
    const rows = edited((record) => {
      record.trackDetails = [row('2026-03-05 00:00:00', 'Moving'), row('2026-03-04 21:07:00', 'Group, Arrived', 'HUB'),
        row('2026-03-04 21:07:00', 'Arrived', 'HUB'), row('2026-03-04 21:07:00', 'Group, Arrived', 'OTHER HUB'), row('2026-03-03 10:15:42', 'Departed', 'ORIGIN')];
    });
    expect(parseHualeiTrack(rows, NUMBER, tenant, READ_AT)?.events?.map(({ time, local_time, description, location }) => [time ?? local_time, description, location]))
      .toEqual([['2026-03-05', 'Moving', undefined], ['2026-03-04T21:07:00', 'Arrived', 'HUB'], ['2026-03-04T21:07:00', 'Group, Arrived', 'OTHER HUB'],
        ['2026-03-03T10:15:42+08:00', 'Departed', 'ORIGIN']]);
    // Without them, every row is on the platform's clock and each wording stands.
    expect(parseHualeiTrack(rows, NUMBER, GZYL, READ_AT)?.events?.map(({ time, description }) => [time, description])).toEqual([
      ['2026-03-05T00:00:00+08:00', 'Moving'], ['2026-03-04T21:07:00+08:00', 'Group, Arrived'], ['2026-03-04T21:07:00+08:00', 'Arrived'],
      ['2026-03-04T21:07:00+08:00', 'Group, Arrived'], ['2026-03-03T10:15:42+08:00', 'Departed']]);
  });

  it("reads the last mile's rows in capitals under GB, and those it adds after them, on British time, and lists rows by instant", () => {
    const read = (tenant: HualeiTenant, ...rows: [string, string, string][]) => parseHualeiTrack(edited((record) => {
      record.trackDetails = rows.map(([clock, content, place]) => row(clock, content, place));
    }), NUMBER, tenant, Date.parse('2026-03-10T00:00:00Z'))!.events!.map(({ time, local_time, description }) => [time ?? local_time, description]);
    expect(read(GZYL, ['2026-03-06 13:19:21', 'Parcel has been delivered successfully', 'GB'], ['2026-03-06 07:22:33', 'OUT FOR DELIVERY', 'GB'],
      ['2026-03-05 17:11:37', 'DELIVERY ATTEMPTED: NO ONE HOME', 'GB SAMPLE DO'], ['2026-03-05 09:10:59', 'SHIPMENT RECEIVED IN DEPOT', 'GB'],
      ['2026-03-05 14:00:00', 'Released by customs', 'GB'], ['2026-03-04 08:00:00', 'Handed to the airline', 'GB'])).toEqual([
      ['2026-03-06T13:19:21+00:00', 'Parcel has been delivered successfully'], ['2026-03-06T07:22:33+00:00', 'OUT FOR DELIVERY'],
      ['2026-03-05T17:11:37+00:00', 'DELIVERY ATTEMPTED: NO ONE HOME'], ['2026-03-05T09:10:59+00:00', 'SHIPMENT RECEIVED IN DEPOT'],
      ['2026-03-05T14:00:00+08:00', 'Released by customs'], ['2026-03-04T08:00:00+08:00', 'Handed to the airline'],
    ]);
    // A row whose clock nothing names, and a delivery left on Beijing's, stay in the place their digits have beside a zoned row.
    const unplaced: HualeiTenant = { ...GZYL, clock: ({ location }) => (location ? 'platform' : 'wall') };
    expect(read(unplaced, ['2026-03-06 09:40:00', 'DELIVERY ATTEMPTED', ''], ['2026-03-06 07:22:33', 'OUT FOR DELIVERY', 'GB'],
      ['2026-03-06 06:10:00', 'At the depot', '']).map(([time]) => time)).toEqual(['2026-03-06T09:40:00', '2026-03-06T07:22:33+00:00', '2026-03-06T06:10:00']);
    expect(read(GZYL, ['2026-03-06 12:10:00', 'Delivered', 'Sampleford'], ['2026-03-06 07:22:33', 'OUT FOR DELIVERY', 'GB']).map(([, wording]) => wording))
      .toEqual(['Delivered', 'OUT FOR DELIVERY']);
  });

  it('puts a mistyped year right by when the platform wrote the row, and leaves out a row whose day is wrong too', () => {
    const typed = (clock: string, content: string, written: string) => ({ ...row(clock, content), track_createdate: written });
    const read = (...rows: Reply[]) => parseHualeiTrack(edited((record) => {
      record.trackDetails = [typed('2026-03-05 10:00:00', 'Example step', '2026-03-05 10:00:00'), typed('2026-03-02 10:00:00', 'Example start', '2026-03-02 10:00:00'), ...rows];
    }), NUMBER, GZYL, READ_AT)!.events!.map(({ time, description }) => [time, description]);
    const others = [['2026-03-05T10:00:00+08:00', 'Example step'], ['2026-03-02T10:00:00+08:00', 'Example start']];
    expect(read(typed('2011-03-04 00:00:00', 'Left the example', '2026-03-05 18:00:00')))
      .toEqual([others[0], ['2026-03-04T00:00:00+08:00', 'Left the example'], others[1]]);
    // Last year's, typed in the first days of a new one.
    expect(read(typed('2025-03-04 09:00:00', 'Left the example', '2026-03-05 18:00:00'))[1]).toEqual(['2026-03-04T09:00:00+08:00', 'Left the example']);
    // No year puts the August day in the fortnight before the row was written.
    expect(read(typed('2011-08-24 00:00:00', 'Left the example', '2026-03-05 18:00:00'))).toEqual(others);
    // Without the platform's creation time nothing tells the year is wrong, nor on an old history written anew.
    expect(read(typed('2011-03-04 00:00:00', 'Left the example', ''))[2]).toEqual(['2011-03-04T00:00:00+08:00', 'Left the example']);
    const old = ['01', '02', '03'].map((day) => typed(`2024-05-${day} 09:00:00`, `Old step ${day}`, `2026-03-05 18:00:${day}`));
    expect(read(...old)).toHaveLength(5);
  });

  it('reads a row of a lone digit or full stop as one without words: by its place, or not at all', () => {
    const read = (content: string, location = '') => parseHualeiTrack(edited((record) => {
      record.trackDetails.unshift(row('2026-03-06 09:00:00', content, location));
    }), NUMBER, GZYL, READ_AT)!.events!;
    const worded = read('Example scan');
    for (const content of ['1', '.', ' 3 ']) expect(read(content), content).toEqual(worded.slice(1));
    expect(read('1', 'Example Town')[0]).toMatchObject({ description: 'Example Town' });
  });

  it('keeps the stage of the scan before the day a flight is expected, whatever layout the staff wrote it in', () => {
    const read = (content: string) => parseHualeiTrack(edited((record) => {
      record.trackDetails.unshift(row('2026-03-06 09:00:00', content), row('2026-03-06 08:00:00', 'Goods leave the operation center'));
    }), NUMBER, GZYL, READ_AT)!;
    for (const content of ['预计3.8日起飞', '预计3/8号航班', '预计2026-03-08起飞', 'Flight ETD March 8', 'The flight is expected to depart on 3/8 and land on 3/9']) {
      expect(read(content).events![0], content).toMatchObject({ stage: 'in_transit', stage_source: 'none' });
      expect(read(content), content).toMatchObject({ current_stage: 'in_transit' });
    }
    expect(read('航班起飞，预计3/8号落地').events![0]).toMatchObject({ stage: 'in_transit', stage_source: 'wording:language' });
  });

  it('keeps no place where the tracker prints a word for none', () => {
    expect(['SYSTEM', 'US, SYSTEM, SYSTEM', 'Delivery Location', '海关', 'Linehaul Agent', 'LINEHAUL AGENT'].map((place) => hualeiPlace(place)))
      .toEqual(['', '', '', '', '', '']);
    expect(hualeiPlace('Shenzhen')).toBe('Shenzhen');
    expect(hualeiPlace('dalla sede operativa di MILANO (MI)')).toBe('MILANO (MI)');
    expect(hualeiPlace('Linehaul Agent Hub')).toBe('Linehaul Agent Hub');
  });

  it('reads a place without the offset a line writes after it, lists a scan copied with it once, and lets a row stored with it keep its identity', () => {
    for (const [written, shown] of [['HK+08:00', 'HK'], ['EXAMPLE CITY, CHINA-05:00', 'EXAMPLE CITY, CHINA'], ['31000000;+08:00', ''], ['75001', '75001'],
      ['EXAMPLETOWN, 75001 +01:00', 'EXAMPLETOWN, 75001']] as const) {
      expect(hualeiShownPlace(written), written).toBe(shown);
      if (written !== '75001') expect(hualeiIdentityPolicy('gzyl').matches!({ stage: 'in_transit', description: 'Flight departure', location: shown, providerCode: '' },
        { stage: 'in_transit', description: 'Flight departure', location: written, providerCode: '' }), written).toBe(true);
    }
    expect(parseHualeiTrack(edited((record) => {
      record.trackDetails = [row('2026-03-06 12:10:07', 'Flight departure', 'HK+08:00'), row('2026-03-06 12:10:07', 'Flight departure', 'HK')];
    }), NUMBER, GZYL, Date.parse('2026-03-10T00:00:00Z'))!.events).toHaveLength(1);
  });

  it('drops a partner\'s empty field and the place written again from a wording', () => {
    expect(hualeiWording('CANADA, The item is out for delivery,null', 'CANADA')).toBe('The item is out for delivery');
    expect(hualeiWording('Package delivered，NULL', '')).toBe('Package delivered');
    expect(hualeiWording('Annullé', '')).toBe('Annullé');
  });

  it('keeps no postcode or signatory in the text the status maps read', () => {
    expect(hualeiScanText('Arrived at EXAMPLETOWN 0000 hub, signed by Synthetic Clerk')).toBe('Arrived at EXAMPLETOWN hub');
    expect(hualeiScanText('已签收，签收人：测试')).toBe('已签收');
    expect(hualeiScanText('EXAMPLETOWN, 75001')).toBe('EXAMPLETOWN');
    // A row worded with a mark alone says nothing.
    expect(hualeiScanText(' . ')).toBe('');
    expect(hualeiScanText('。')).toBe('');
    // A space GBK could not carry arrives as a question mark between two words.
    expect(hualeiScanText('Customs?clearance?completed')).toBe('Customs clearance completed');
    // So does one between a month and its day.
    expect(hualeiScanText('Flight is expected to take off on November?4')).toBe('Flight is expected to take off on November 4');
    expect(hualeiScanText('Where is it? Arrived')).toBe('Where is it? Arrived');
    // A French letter GBK has no room for, in the words the destination post's rows use, comes back.
    expect(hualeiScanText('Votre Colissimo va bient?t nous être confié !')).toBe('Votre Colissimo va bientôt nous être confié !');
    expect(hualeiScanText('Il sera mis en livraison au plus t?t.')).toBe('Il sera mis en livraison au plus tôt.');
    expect(hualeiScanText('Votre colis a été re?u au dép?t, puis à l\'entrep?t, avant la Bo?te aux lettres'))
      .toBe('Votre colis a été reçu au dépôt, puis à l\'entrepôt, avant la Boîte aux lettres');
    expect(hualeiScanText('Bientot?arrive')).toBe('Bientot arrive');
    // So does the ç or ã of J&T Express Brazil's customs rows.
    expect(hualeiScanText('Iniciado o processo de desembara?o aduaneiro')).toBe('Iniciado o processo de desembaraço aduaneiro');
    expect(hualeiScanText('A remessa foi desembara?ada pela aduana')).toBe('A remessa foi desembaraçada pela aduana');
    expect(hualeiScanText('Revis?o de tributo concluída - Remessa liberado')).toBe('Revisão de tributo concluída - Remessa liberado');
    expect(hualeiScanText('Revis?ones?done')).toBe('Revis ones done');
    // A tenant whose copied rows hold letters GBK cannot carry, as Finnish ä, keeps each question mark as received.
    expect(hualeiScanText('L?hetys noudettavissa')).toBe('L hetys noudettavissa');
    expect(hualeiScanText('L?hetys noudettavissa', 500, { lostLetters: true })).toBe('L?hetys noudettavissa');
    // It still loses no French letter, signatory or postcode.
    expect(hualeiScanText('Votre colis arrive bient?t à EXAMPLETOWN 0000, signed by Synthetic Clerk', 500, { lostLetters: true }))
      .toBe('Votre colis arrive bientôt à EXAMPLETOWN');
    // Longer runs, codes and clocks are not postcodes.
    expect(hualeiScanText('Flight CA123 at 10:30, bag 1234567')).toBe('Flight CA123 at 10:30, bag 1234567');
    // Nor is a date's year.
    for (const text of ['Expected on 2026-10-24', 'Delivered on 24/10/2026 at 10:00', 'Delivered at 11:55 am on March 10, 2026 in EXAMPLETOWN']) {
      expect(hualeiScanText(text), text).toBe(text);
    }
    expect(hualeiScanText('Delivered on 24.10.2026 in EXAMPLETOWN 99999')).toBe('Delivered on 24.10.2026 in EXAMPLETOWN');
    expect(hualeiScanText('Delivered Dec 5 2026 in EXAMPLETOWN 9999')).toBe('Delivered Dec 5 2026 in EXAMPLETOWN');
    expect(hualeiScanText('Delivered EXAMPLETOWN 13, 99999')).toBe('Delivered EXAMPLETOWN 13');
    // A delivery row's place written with a postcode of another form.
    for (const place of ['EXAMPLETOWN 999 99', 'EXAMPLETOWN 99-999', 'EXAMPLETOWN 9999-999', 'EXAMPLETOWN Z9Z 9Z9', 'EXAMPLETOWN ZZ9 9ZZ', 'EXAMPLETOWN 9999 ZZ']) {
      expect(hualeiScanText(place), place).toBe('EXAMPLETOWN');
    }
    expect(hualeiScanText('Z9Z9Z9')).toBe('');
    // With its country's letters before it, or in brackets after the town.
    for (const place of ['ZZ-9999 EXAMPLETOWN', 'Z-99999 EXAMPLETOWN', 'ZZ-9999 ZZ EXAMPLETOWN', 'ZZ-99-999 EXAMPLETOWN', 'ZZ-999 99 EXAMPLETOWN',
      'ZZ-9999-999 EXAMPLETOWN', 'EXAMPLETOWN(9999)', 'EXAMPLETOWN （99999）']) {
      expect(hualeiScanText(place), place).toBe('EXAMPLETOWN');
    }
  });

  it('shows a row with the postcode and the signatory it names, the postcode a part of its place', () => {
    expect(hualeiShownWording('US, 00000, Arrived at EXAMPLETOWN 0000 hub, signed by Jane Example', 'US, 00000')).toBe('Arrived at EXAMPLETOWN 0000 hub, signed by Jane Example');
    for (const [written, shown] of [['EXAMPLETOWN, 75001', 'EXAMPLETOWN, 75001'], ['00000 Example Town, ZZ', 'Example Town, 00000, ZZ'],
      ['EXAMPLE TOWN, ZZ 00000 US', 'EXAMPLE TOWN, ZZ, 00000, US'], ['EXAMPLETOWN（99999）', 'EXAMPLETOWN, 99999'], ['ZZ-9999 EXAMPLETOWN', 'EXAMPLETOWN, ZZ-9999'],
      ['EXAMPLETOWN ZZ9 9ZZ', 'EXAMPLETOWN, ZZ9 9ZZ'], ['99999', '99999'], ['EXAMPLETOWN', 'EXAMPLETOWN'], ['US, SYSTEM, SYSTEM', ''],
      ['fr', 'FR'], ['kj', '']] as const) {
      expect(hualeiShownPlace(written), written).toBe(shown);
    }
    expect(hualeiSignatory('已签收，签收人：测试')).toBe('测试');
    expect(hualeiSignatory('Delivered. Signed for by: J. Example, front desk')).toBe('J. Example');
    expect(hualeiSignatory('Delivered')).toBe('');
  });

  it('keeps no markup in scan text', () => {
    // DHL's row as JRT copies it, its link escaped, and as a page shows it.
    const failed = 'The shipment could not be delivered. Please find more information here.';
    expect(hualeiScanText('The shipment could not be delivered. Please find more information&lt;a href=https://www.example.com/help.html#not-delivered&gt; here.&lt;/a&gt;'))
      .toBe(failed);
    expect(hualeiScanText('The shipment could not be delivered. Please find more information<a href="https://www.example.com/help.html"> here.</a>'))
      .toBe(failed);
    expect(hualeiScanText('Handed to A &amp; B Logistics')).toBe('Handed to A & B Logistics');
    expect(hualeiScanText('Weight <2 kg, 3 > 2')).toBe('Weight <2 kg, 3 > 2');
  });

  it('takes over a row stored without the postcode or the signatory the scan shows, or with the postcode beside its town', () => {
    const policy = sameInstantIdentityPolicy('gzyl', { supportsScanMatching: true });
    const stored = { stage: 'delivered', description: 'Delivered', location: 'EXAMPLETOWN', providerCode: '' };
    const shown = { ...stored, location: 'EXAMPLETOWN, 99-999' };
    expect(policy?.matches?.(shown, stored)).toBe(true);
    expect(policy?.matches?.(shown, { ...stored, location: 'EXAMPLETOWN 99-999' })).toBe(true);
    expect(policy?.matches?.({ ...shown, description: 'Delivered, signed by Jane Example' }, stored)).toBe(true);
    expect(policy?.matches?.({ ...stored, location: 'EXAMPLE TOWN, ZZ, 00000, US' }, { ...stored, location: 'EXAMPLE TOWN, ZZ US' })).toBe(true);
    expect(policy?.matches?.({ ...stored, location: '99-999' }, { ...stored, location: '' })).toBe(true);
    expect(policy?.matches?.({ ...shown, location: 'OTHERTOWN, 99-999' }, stored)).toBe(false);
    expect(policy?.matches?.({ ...shown, description: 'Out for delivery' }, stored)).toBe(false);
    expect(policy?.matches?.({ ...stored, location: '' }, stored)).toBe(false);
  });
});

describe('rows copied from USPS, GOFO and SpeedX', () => {
  it('reads where the parcel was left from the words they always use, and no town or person', () => {
    for (const [wording, spot] of [['Delivered, In/At Mailbox', 'In/At Mailbox'], ['Delivered, Door/Yard. For delivery issues, contact GOFO', 'Door/Yard'],
      ['Delivered, Front Door/Porch -> Your item was delivered', 'Front Door/Porch'], ['Delivered, Left with Individual', 'Left with Individual'], ['Delivered by Mailbox', 'Mailbox'], ['Delivered by Mailbox, PIN: No, Door NO: -.', 'Mailbox'],
      ['Delivered, Garage or Other Location at Address', 'Garage or Other Location at Address'], ['Delivered, Parcel Locker -', 'Parcel Locker'],
      ['Delivered. Position: Front Door', 'Front Door'], ['Delivered. Position: Lobby.', 'Lobby']] as const) {
      expect(hualeiLeftAt(wording), wording).toBe(spot);
    }
    for (const wording of ['Delivered', 'Delivered, Example Town', 'Delivered, Individual Picked Up at Post Office', 'Delivered, signed by Jane Example', 'Delivered by Mailbox Example Shop', 'Delivered. Position: Meet customer', 'Out for delivery. Position: Lobby', undefined]) {
      expect(hualeiLeftAt(wording), wording).toBe('');
    }
  });

  it('takes no day for a promise from a row on Beijing time alone', () => {
    const round = { stage: 'out_for_delivery', description: 'Out for Delivery, Expected Delivery Between 10:00am and 2:00pm' };
    expect(hualeiRoundEstimate({ ...round, time: '2026-03-11T00:10:00+08:00' })).toBeNull();
    expect(hualeiRoundEstimate({ ...round, time: '2026-03-10T09:10:00-07:00', time_zone: 'America/Los_Angeles' })).toBe('2026-03-10 10:00–14:00');
    expect(hualeiRoundEstimate({ ...round, stage: 'in_transit', local_time: '2026-03-10T09:10:00' })).toBeNull();
  });
});

describe('Hualei delivery partners', () => {
  const SWISS = 'RR123456785CH';
  const handedOver = (label: string, transfer: string, country = 'CH') => edited((record) => {
    record.channel_name = label;
    record.business_channeltransfercode = transfer;
    record.consigneeCountry = country;
  });

  it('names a partner only for a label the table holds, a number its detection offers and a destination it serves', () => {
    for (const label of ['Swiss Post', 'SWISS  POST', 'swisspost', 'Post CH', '瑞士邮政']) expect(hualeiPartner(label, SWISS, 'CH'), label).toBe('swiss-post');
    expect(hualeiPartner('Swiss Post', SWISS)).toBe('swiss-post');
    expect(hualeiPartner('Swiss Express Line', SWISS, 'CH')).toBeUndefined();
    expect(hualeiPartner('Swiss Post', 'GZTEST00000001', 'CH')).toBeUndefined();
    expect(hualeiPartner('Swiss Post', SWISS, 'DE')).toBeUndefined();
  });

  it('hands the parcel to the delivery carrier under the channel’s transfer number', () => {
    const result = parseHualeiTrack(handedOver('Swiss Post', SWISS), NUMBER, GZYL, READ_AT)!;
    expect(result).toMatchObject({ delivery_carrier: 'swiss-post', delivery_tracking_number: SWISS, destination_country: 'CH' });
    expect(deliveryHandoff('gzyl', NUMBER, result)).toEqual({ carrier: 'swiss-post', number: SWISS, basis: 'partner' });
    // The transfer number also finds the order; asked for it, the partner is named alone.
    const asked = parseHualeiTrack(handedOver('Swiss Post', SWISS), SWISS, GZYL, READ_AT)!;
    expect(asked).toMatchObject({ delivery_carrier: 'swiss-post', canonical_tracking_number: NUMBER });
    expect(asked.delivery_tracking_number).toBeUndefined();
    for (const payload of [handedOver('Swiss Express Line', SWISS), handedOver('Swiss Post', 'ZZ000000001'), handedOver('Swiss Post', SWISS, 'DE'),
      handedOver('', SWISS)]) {
      const other = parseHualeiTrack(payload, NUMBER, GZYL, READ_AT)!;
      expect(other.delivery_carrier).toBeUndefined();
      expect(other.delivery_tracking_number).toBeUndefined();
    }
  });

  it('leaves a carrier a tenant hands to unnamed a number its rule claims whole, under a channel that names no other carrier', () => {
    const DHL = 'CJ000000005DE';
    const tenant = { ...GZYL, unlabelledPartners: ['dhl'] } as const;
    const partner = (label: string) => parseHualeiTrack(handedOver(label, DHL, 'IT'), NUMBER, tenant, READ_AT)!.delivery_carrier;
    // A network of the partner's brand, or the tenant itself, is no other carrier.
    // Two letters such as XC name no carrier.
    for (const label of ['', 'DHL', 'DHL Paket', 'DHL Express Line', '欧洲DHL快线-A', 'GZYL Europe', '欧洲专线', 'XC DHL Line']) expect(partner(label), label).toBe('dhl');
    for (const label of ['FedEx', 'Swiss Post', '瑞士邮政', 'Europe UPS Line']) expect(partner(label), label).toBeUndefined();
    // A tenant that names no such carrier hands nothing over without the channel's table.
    expect(parseHualeiTrack(handedOver('DHL', DHL, 'IT'), NUMBER, GZYL, READ_AT)!.delivery_carrier).toBeUndefined();
  });

  it('binds a lone record of the tenant’s own number to the partner’s number the interface found it by, on a tenant whose interface does', () => {
    const DHL = 'CJ000000005DE';
    const plain = { ...GZYL, ownNumber: /^GZTEST\d{8}$/, unlabelledPartners: ['dhl'] } as const;
    const tenant = { ...plain, partnerNumbers: true } as const;
    const result = parseHualeiTrack(fixture('track'), DHL, tenant, READ_AT)!;
    expect(result).toMatchObject({ status: 'in_transit', delivery_carrier: 'dhl', canonical_tracking_number: NUMBER });
    expect(result.delivery_tracking_number).toBeUndefined();
    // Not on another tenant, for a number no partner of the tenant claims whole, nor for a record whose tracking number is not the tenant's.
    for (const [asked, other] of [[DHL, plain], [DHL, { ...tenant, unlabelledPartners: ['swiss-post'] }], ['GZTEST00000009', tenant],
      [DHL, { ...tenant, ownNumber: /^ZZ\d{10}CN$/ }]] as const) {
      expect(() => parseHualeiTrack(fixture('track'), asked, other, READ_AT), asked).toThrow(IndeterminateError);
    }
  });

  it('takes a tracking number the line filled with the partner’s number as the hand-off, not as the order’s own', () => {
    const payload = edited((record) => {
      record.channel_name = '瑞士邮政';
      record.trackingNumber = SWISS;
    });
    const result = parseHualeiTrack(payload, 'SHOP-REF-0001', GZYL, READ_AT)!;
    expect(result).toMatchObject({ delivery_carrier: 'swiss-post', delivery_tracking_number: SWISS });
    expect(result.canonical_tracking_number).toBeUndefined();
  });
});

describe('Hualei tracking page', () => {
  it('reads the waybill bound to the number, with its recipient', () => {
    const result = parseHualeiPage(page('page'), NUMBER, GZYL, READ_AT);
    expect(result).toMatchObject({ status: 'in_transit', current_stage: 'customs', destination_country: 'CH', last_update: '2026-03-05T09:31:20+08:00' });
    expect(result.service_name).toBeUndefined();
    expect(result.events!.map((event) => [event.description, event.location ?? null])).toEqual([
      ['local carrier Agent Import customs clearance', null],
      ['Arrived at EXAMPLETOWN 0000 hub, signed by Synthetic Clerk', 'EXAMPLETOWN, 0000'],
      ['Order information received', null],
    ]);
    expect(parseHualeiPage(page('page'), 'SHOP-REF-0001', GZYL, READ_AT).canonical_tracking_number).toBe(NUMBER);
    const text = JSON.stringify(result);
    expect(result.receiver_name).toBe('Synthetic Recipient');
    expect(text).not.toContain('SHOP-REF-0001');
  });

  it("holds back the delivery row GZYL's script ends in, since the page shows no creation times", () => {
    const after = Date.parse('2026-03-10T00:00:00Z');
    const delivered = page('page').replace('<table style="table-layout:fixed;display: inline-table;">', `$&
                        <tr><td>2026-03-07 10:00:00</td><td></td><td>Delivered 00000 Sampletown</td></tr>`);
    const result = parseHualeiPage(delivered, NUMBER, GZYL, after);
    expect(result).toMatchObject({ current_stage: 'customs', last_update: '2026-03-06T15:10:42+08:00', written_ahead: ['2026-03-07T10:00:00+08:00'] });
    expect(result.events!.map((event) => event.description)).not.toContain('Delivered');
    expect(parseHualeiPage(delivered, NUMBER, XINGHE_FREIGHT, after)).toMatchObject({ current_stage: 'customs' });
    // A tenant whose scripts end in no delivery row shows it as a scan, its town as the place.
    expect(parseHualeiPage(delivered, NUMBER, { ...GZYL, scriptedDelivery: undefined }, after)).toMatchObject({ current_stage: 'delivered',
      events: [expect.objectContaining({ description: 'Delivered', location: 'Sampletown, 00000' }), expect.anything(), expect.anything(), expect.anything(), expect.anything()] });
    expect(parseHualeiPage(page('page'), NUMBER, GZYL, after)).not.toHaveProperty('written_ahead');
  });

  it('reads the answer for an unknown number as not found, and anything else unbound as inconclusive', () => {
    expect(() => parseHualeiPage(page('page-unknown'), 'NOTFOUND000001', GZYL, READ_AT)).toThrow(NotFoundError);
    // The same layout echoing another number is no answer about this one.
    expect(() => parseHualeiPage(page('page-unknown'), 'NOTFOUND000009', GZYL, READ_AT)).toThrow(IndeterminateError);
    expect(() => parseHualeiPage(page('page'), 'GZTEST00000009', GZYL, READ_AT)).toThrow(IndeterminateError);
    const twice = page('page').replace(/(<div class="div_cont">[\s\S]*?)(\s*<\/div>\s*<!--查看附件-->)/, '$1$1$2');
    expect(() => parseHualeiPage(twice, NUMBER, GZYL, READ_AT)).toThrow(IndeterminateError);
    expect(() => parseHualeiPage('<html><body><div class="div_canta"></div></body></html>', NUMBER, GZYL, READ_AT)).toThrow(SchemaError);
    expect(() => parseHualeiPage(page('page').replace('<li class="div_li3 abc">收件人</li>', ''), NUMBER, GZYL, READ_AT)).toThrow(SchemaError);
  });

  it('reads the bare search form as not found only on a tenant that answers an unknown number with it', () => {
    const bare = (echo: string) => '<html><body><form action="trackIndex.htm" method="post">'
      + `<input type="hidden" id='codes' value='${echo}'/><textarea name="documentCode"></textarea></form><div class="div_canta"></div></body></html>`;
    const tenant = { ...GZYL, bareUnknownPage: true as const };
    expect(() => parseHualeiPage(bare(''), NUMBER, tenant, READ_AT)).toThrow(NotFoundError);
    // Without the flag, with the number echoed back and no waybill, or without the form, the page has changed.
    expect(() => parseHualeiPage(bare(''), NUMBER, GZYL, READ_AT)).toThrow(SchemaError);
    expect(() => parseHualeiPage(bare(NUMBER), NUMBER, tenant, READ_AT)).toThrow(SchemaError);
    expect(() => parseHualeiPage('<html><body><div class="div_canta"></div></body></html>', NUMBER, tenant, READ_AT)).toThrow(SchemaError);
    // Its waybills read as on any tenant.
    expect(() => parseHualeiPage(page('page-unknown'), 'NOTFOUND000009', tenant, READ_AT)).toThrow(IndeterminateError);
    expect(parseHualeiPage(page('page'), NUMBER, tenant, READ_AT)).toEqual(parseHualeiPage(page('page'), NUMBER, GZYL, READ_AT));
  });
});

describe('Hualei tracker', () => {
  const tracker = (fetcher: typeof fetch) => new HualeiTracker(GZYL, { fetcher, recorder: NOOP_RECORDER, userAgent: 'SyntheticHost/1.0' });

  it('decodes the track interface’s GBK reply', async () => {
    // [{"ack":"true","data":[{"trackingNumber":"GZTEST00000001","trackDetails":[{"track_date":"2020-01-02 10:00:00","track_content":"货物离开操作中心"}]}]}]
    const body = new Uint8Array([
      ...ascii('[{"ack":"true","data":[{"trackingNumber":"GZTEST00000001","trackDetails":[{"track_date":"2020-01-02 10:00:00","track_content":"'),
      0xbb, 0xf5, 0xce, 0xef, 0xc0, 0xeb, 0xbf, 0xaa, 0xb2, 0xd9, 0xd7, 0xf7, 0xd6, 0xd0, 0xd0, 0xc4,
      ...ascii('"}]}]}]'),
    ]);
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(new Response(body, { headers: { 'Content-Type': 'text/html;charset=GBK' } }));
    await expect(tracker(fetcher).fetch(NUMBER)).resolves.toMatchObject({ last_status_text: '货物离开操作中心' });
    // Its no-row answer in GBK sends the page.
    const noTrack = new Uint8Array([...ascii('[{"ack":"false","message":"'), 0xce, 0xb4, 0xb2, 0xe9, 0xd1, 0xaf, 0xb5, 0xbd, 0xb9, 0xec, 0xbc, 0xa3, ...ascii('"}]')]);
    const paged = vi.fn<typeof fetch>().mockResolvedValueOnce(new Response(noTrack, { headers: { 'Content-Type': 'text/html;charset=GBK' } }))
      .mockResolvedValueOnce(html(page('page-unknown')));
    await expect(tracker(paged).fetch('NOTFOUND000001')).rejects.toBeInstanceOf(NotFoundError);
    expect(paged).toHaveBeenCalledTimes(2);
  });

  it('takes a row whose wording or place GBK lost from the page, and leaves it as it came when the page does not show it whole', async () => {
    // A partner's Hebrew row: GBK holds none of its letters.
    const lost = edited((record) => record.trackDetails.unshift({ ...row('2026-03-06 09:00:00', '????? ??"?', '?? ????'), track_kind: 'IL' }));
    const shown = page('page').replace('<table style="table-layout:fixed;display: inline-table;">', `$&
                        <tr><td>2026-03-06 09:00:00</td><td>תל אביב</td><td>החזרה למ"ר</td></tr>`);
    const fetcher = vi.fn<typeof fetch>().mockResolvedValueOnce(json(lost)).mockResolvedValueOnce(html(shown));
    await expect(tracker(fetcher).fetch(NUMBER)).resolves.toMatchObject({ events: expect.arrayContaining([
      expect.objectContaining({ description: 'החזרה למ"ר', location: 'תל אביב', provider_code: 'IL', time: '2026-03-06T09:00:00+08:00' }),
    ]) });
    expect(fetcher.mock.calls[1]![1]).toMatchObject({ method: 'POST', body: new URLSearchParams({ documentCode: `${NUMBER}\r\n` }) });
    // A page that shows the number as no one shipment, or the row on another clock or of another length, puts nothing right.
    const kept = (html: string) => parseHualeiTrack(lost, NUMBER, GZYL, READ_AT, html)!.events![0];
    expect(kept(shown.replaceAll(NUMBER, 'GZTEST00000009'))).toMatchObject({ description: '????? ??"?', location: '?? ????' });
    expect(kept(shown.replace('2026-03-06 09:00:00', '2026-03-06 09:00:01'))).toMatchObject({ description: '????? ??"?' });
    expect(kept(shown.replace('החזרה למ"ר', 'החזרה'))).toMatchObject({ description: '????? ??"?' });
    // Nor does a page that cannot be read, and a reply that lost nothing asks for none.
    const failed = vi.fn<typeof fetch>().mockResolvedValueOnce(json(lost)).mockResolvedValueOnce(html('', 500));
    await expect(tracker(failed).fetch(NUMBER)).resolves.toMatchObject({ events: expect.arrayContaining([expect.objectContaining({ description: '????? ??"?' })]) });
    const whole = vi.fn<typeof fetch>().mockResolvedValue(json(fixture('track')));
    await tracker(whole).fetch(NUMBER);
    expect(whole).toHaveBeenCalledTimes(1);
  });

  it('takes a Latin place whose letter GBK lost from the page, which shows its UTF-8 read as Latin-1', () => {
    // A German place: the interface gives a question mark for each byte of its ü, the page those bytes as Latin-1.
    const wording = 'The shipment has been processed in the delivery base.';
    const lost = edited((record) => record.trackDetails.unshift(row('2026-03-06 09:00:00', wording, 'M??nchen')));
    const shown = page('page').replace('<table style="table-layout:fixed;display: inline-table;">', `$&
                        <tr><td>2026-03-06 09:00:00</td><td>M&Atilde;&frac14;nchen</td><td>${wording}</td></tr>`);
    expect(parseHualeiTrack(lost, NUMBER, GZYL, READ_AT, shown)!.events![0]).toMatchObject({ description: wording, location: 'München' });
    // A page whose place has another length puts nothing right.
    expect(parseHualeiTrack(lost, NUMBER, GZYL, READ_AT, shown.replace('M&Atilde;&frac14;nchen', 'Mnchen'))!.events![0])
      .toMatchObject({ location: 'M??nchen' });
  });

  it('asks the page with the form’s field when the interface has no row', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValueOnce(json(fixture('no-track'))).mockResolvedValueOnce(html(page('page-unknown')));
    await expect(tracker(fetcher).fetch('notfound000001', { budgetMs: 5000 })).rejects.toMatchObject({ kind: 'not_found' });
    const [url, init] = fetcher.mock.calls[1]!;
    expect(String(url)).toBe('http://134.175.243.207:8082/trackIndex.htm');
    expect(init).toMatchObject({ method: 'POST', redirect: 'manual', signal: expect.any(AbortSignal),
      headers: { 'Content-Type': 'application/x-www-form-urlencoded', 'User-Agent': 'SyntheticHost/1.0' } });
    expect(String(init!.body)).toBe('documentCode=NOTFOUND000001%0D%0A');
  });

  it('answers the picture check some tenants put before the page, in the session the check opens', async () => {
    const picture = new Uint8Array([0xff, 0xd8, 0xff, 0xd9]);
    /** A tenant whose page asks for the picture's characters, accepting `accepted` alone. */
    const site = (accepted: string | null, pictureType = 'image/jpeg') => vi.fn<typeof fetch>(async (input, init) => {
      const url = String(input);
      if (url.includes('/selectTrack.htm')) return json(fixture('no-track'));
      if (url.includes('/imageServlet.sv')) return new Response(picture, { headers: { 'Content-Type': pictureType } });
      if (accepted && new URLSearchParams(String(init!.body)).get('verifyCode') === accepted) return html(page('page-unknown'));
      return new Response(page('picture-check'), { headers: { 'Content-Type': 'text/html;charset=utf-8', 'Set-Cookie': 'JSESSIONID=SESSION1; Path=/; HttpOnly' } });
    });
    const checked = (fetcher: typeof fetch, solveCaptcha: (image: Uint8Array) => Promise<string>) =>
      new HualeiTracker(GZYL, { fetcher, recorder: NOOP_RECORDER, userAgent: 'SyntheticHost/1.0', solveCaptcha }).fetch('NOTFOUND000001');
    const fetcher = site('AB12');
    const solve = vi.fn<(image: Uint8Array) => Promise<string>>(async () => 'AB12');
    await expect(checked(fetcher, solve)).rejects.toBeInstanceOf(NotFoundError);
    expect(solve).toHaveBeenCalledOnce();
    expect(solve.mock.calls[0]![0]).toEqual(picture);
    expect(fetcher).toHaveBeenCalledTimes(4);
    const [pictureUrl, pictureInit] = fetcher.mock.calls[2]!;
    expect(String(pictureUrl)).toMatch(/^http:\/\/134\.175\.243\.207:8082\/imageServlet\.sv\?t=\d+$/);
    expect(pictureInit).toMatchObject({ method: 'GET', headers: { Cookie: 'JSESSIONID=SESSION1' } });
    expect(fetcher.mock.calls[3]![1]).toMatchObject({ method: 'POST', headers: { Cookie: 'JSESSIONID=SESSION1' } });
    expect(String(fetcher.mock.calls[3]![1]!.body)).toBe('documentCode=NOTFOUND000001%0D%0A&verifyCode=AB12');
    // A picture can show a sum, whose result is one or two digits.
    await expect(checked(site('7'), async () => '7')).rejects.toBeInstanceOf(NotFoundError);
    // Refused or unread pictures, and a check that sends no picture, leave the answer to the challenge.
    await expect(checked(site(null), async () => 'AB12')).rejects.toMatchObject({ kind: 'challenge', message: expect.stringContaining('3 refused, 0 unread') });
    const unread = site('AB12');
    await expect(checked(unread, async () => 'AB?')).rejects.toMatchObject({ kind: 'challenge', message: expect.stringContaining('0 refused, 3 unread') });
    expect(unread.mock.calls.filter(([, init]) => String(init?.body ?? '').includes('verifyCode'))).toHaveLength(0);
    await expect(checked(site('AB12', 'text/html'), async () => 'AB12')).rejects.toMatchObject({ kind: 'challenge', message: expect.stringContaining('sent no picture') });
  });

  it('keeps refusals, blocks, changed replies and network failures apart', async () => {
    const once = (response: Response) => tracker(vi.fn<typeof fetch>().mockResolvedValue(response)).fetch(NUMBER);
    await expect(once(json({}, 429, { 'Retry-After': '30' }))).rejects.toMatchObject({ kind: 'rate_limited', retryAfterMs: 30_000 });
    await expect(once(new Response('', { status: 302, headers: { Location: '/login.htm' } }))).rejects.toBeInstanceOf(TransportError);
    await expect(once(html('Not Found', 404))).rejects.toBeInstanceOf(TransportError);
    await expect(once(html('<html><head><title>Just a moment...</title></head></html>'))).rejects.toBeInstanceOf(ChallengeError);
    await expect(once(html('<html><head><title>安全验证</title></head></html>'))).rejects.toBeInstanceOf(ChallengeError);
    await expect(once(html('<html><head><title>请完成安全验证</title></head></html>'))).rejects.toBeInstanceOf(ChallengeError);
    await expect(once(html('<html><body>Service Unavailable</body></html>'))).rejects.toBeInstanceOf(SchemaError);
    // A page in place of the results is a block when it is one, else a changed page.
    const paged = (body: string) => tracker(vi.fn<typeof fetch>().mockResolvedValueOnce(json(fixture('no-track'))).mockResolvedValueOnce(html(body))).fetch(NUMBER);
    await expect(paged('<html><head><title>验证码</title></head></html>')).rejects.toBeInstanceOf(ChallengeError);
    await expect(paged('<html><body>login</body></html>')).rejects.toBeInstanceOf(SchemaError);
    await expect(tracker(vi.fn<typeof fetch>()).fetch('GZ,TEST0001')).rejects.toBeInstanceOf(InvalidInputError);
  });

  it('sends a read that fails to reach the tracker once more, within the budget', async () => {
    const fetcher = vi.fn<typeof fetch>().mockRejectedValueOnce(new TypeError('fetch failed')).mockResolvedValueOnce(json(fixture('track')));
    const recorder = { ...NOOP_RECORDER, step: vi.fn(), lookup: vi.fn() };
    await expect(new HualeiTracker(GZYL, { fetcher, recorder }).fetch(NUMBER, { budgetMs: 4000 })).resolves.toMatchObject({ status: 'in_transit' });
    expect(fetcher).toHaveBeenCalledTimes(2);
    expect(recorder.step.mock.calls.map(([record]) => [record.step, record.outcome])).toEqual([['direct', 'transport'], ['retry', 'ok']]);
  });
});

describe('GOFO’s clock for a row a tracker copies', () => {
  const at = (location: string, content = 'Delivered, Door/Yard.') =>
    hualeiGofoClock({ clock: '2026-05-22 13:05:10', written: '2026-05-23 14:21:07', content, location, code: '' })?.zone;

  it('is that of the town in its state, and of GOFO’s station for a name alone', () => {
    // GOFO's hubs in the Bay Area are in Newark and Richmond.
    expect(at('Newark', 'Arrived at GOFO Regional Hub')).toBe('America/Los_Angeles');
    expect(at('Newark, NJ')).toBe('America/New_York');
    expect(at('Richmond, VA')).toBe('America/New_York');
    expect(at('Cantonment, FL')).toBe('America/Chicago');
    expect(at('ORD02.V, IL')).toBe('America/Los_Angeles');
    expect(at('Peru')).toBeUndefined();
  });
});
