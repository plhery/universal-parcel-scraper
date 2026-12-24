import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { carrierIdFromName, isKnownCarrierName } from '../../core/catalog/hints.js';
import { recognitionAskedCarriers } from '../../core/catalog/recognition.js';
import { statusMapAnswer } from '../../core/catalog/statusMaps.js';
import { detectCarrierMatch } from '../../core/detection/index.js';
import { NoHistoryError } from '../../core/errors/index.js';
import { normalizeStatusWording } from '../../core/status/statusMap.js';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { parseHualeiTrack } from '../gzyl/hualei.js';
import { adapter, MtscnTracker } from './adapter.js';
import { MTSCN, MTSCN_ORIGIN, parseMtscnPage, parseMtscnTrack, splitMtscnRow } from './parser.js';
import { statusMap } from './status.js';
import statuses from './statuses.json' with { type: 'json' };
import carrier from './carrier.json' with { type: 'json' };

const NUMBER = 'AMTS990000001FS';
const REFERENCE = 'SHOP-REF-0009';
// Noon in Beijing on 20 March: the script's last three rows are still ahead.
const READ_AT = Date.parse('2026-03-20T04:00:00Z');
const AFTER = Date.parse('2026-04-01T04:00:00Z');
type Reply = [{ data: [{ trackDetails: Record<string, string>[]; businessStatusCode: string }] }];
const fixture = (name: string): unknown => JSON.parse(readFileSync(new URL(`./fixtures/${name}.json`, import.meta.url), 'utf8'));
/** The record with each row written at its own clock, rather than all at the order's creation. */
const asWritten = (reply: unknown) => {
  const copy = structuredClone(reply) as Reply;
  for (const row of copy[0].data[0].trackDetails) row.track_createdate = row.track_date!;
  return copy;
};
/** The track fixture's record, every row written at `written` when given, changed in place by `change`. */
const edited = (written: string | null, change: (record: Reply[0]['data'][0]) => void = () => {}) => {
  const copy = structuredClone(fixture('track')) as Reply;
  if (written) for (const row of copy[0].data[0].trackDetails) row.track_createdate = written;
  change(copy[0].data[0]);
  return copy;
};
const page = (name: string) => readFileSync(new URL(`./fixtures/${name}.html`, import.meta.url), 'utf8');
const json = (body: unknown) => new Response(JSON.stringify(body), { headers: { 'Content-Type': 'text/html;charset=UTF-8' } });
const html = (body: string) => new Response(body, { headers: { 'Content-Type': 'text/html;charset=UTF-8' } });
const environment = (fetcher: typeof fetch) => ({ fetcher, recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });

describe('Meiteshun Logistics tracking adapter', () => {
  it('asks its own Hualei tracker for the whole number over plain HTTP', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(json(fixture('track')));
    await expect(new MtscnTracker({ fetcher, recorder: NOOP_RECORDER }).fetch('amts 990000001 fs')).resolves.toMatchObject({ destination_country: 'US' });
    const [url, init] = fetcher.mock.calls[0]!;
    expect(String(url)).toBe(`${MTSCN_ORIGIN}/selectTrack.htm?documentCode=${NUMBER}`);
    expect(MTSCN_ORIGIN).toBe('http://182.254.194.208:8082');
    expect(init).toMatchObject({ method: 'GET', signal: expect.any(AbortSignal) });
    expect(adapter(environment(fetcher))).toMatchObject({ id: 'mtscn', recordsSteps: true, steps: ['direct', 'retry'] });
  });

  it('holds back the script written at the order’s creation, its delivery included', () => {
    const result = parseMtscnTrack(fixture('track'), NUMBER, AFTER)!;
    expect(result).toMatchObject({ status: 'in_transit', current_stage: 'accepted',
      last_status_text: 'The package has been collected and is ready to be sent to the distribution center',
      service_name: 'Synthetic Small Parcel', destination_country: 'US' });
    // Of the script only the collection is a scan; its sorting centre's rows are named with the rest.
    expect(result.written_ahead).toContain('2026-03-02T12:56:49+08:00');
    expect(result.events).toEqual([
      {
        time: '2026-03-01T18:16:00+08:00', description: 'The package has been collected and is ready to be sent to the distribution center',
        stage: 'accepted', stage_source: 'carrier_map', written_at: '2026-03-02T05:40:40+08:00',
      },
    ]);
    // Every row ahead: the order exists, with nothing to show yet.
    expect(() => parseMtscnTrack(fixture('track'), NUMBER, Date.parse('2026-03-01T00:00:00Z'))).toThrow(NoHistoryError);
  });

  it('shows the script’s collection once its clock has passed, however far ahead it was written', () => {
    const due = Date.parse('2026-03-01T10:16:00Z');
    for (const written of ['2026-03-01 10:05:30', '2026-03-01 02:05:30']) {
      expect(() => parseMtscnTrack(edited(written), NUMBER, due - 1000), written).toThrow(expect.objectContaining({ name: 'NoHistoryError',
        reason: 'written_ahead', writtenAhead: expect.arrayContaining(['2026-03-01T18:16:00+08:00']) }));
      const result = parseMtscnTrack(edited(written), NUMBER, due)!;
      expect(result, written).toMatchObject({ current_stage: 'accepted', last_update: '2026-03-01T18:16:00+08:00' });
      expect(result.events, written).toHaveLength(1);
      expect(result.written_ahead, written).not.toContain('2026-03-01T18:16:00+08:00');
    }
  });

  it('holds back every later row of the script, however soon its clock', () => {
    const collected = 'The package has been collected and is ready to be sent to the distribution center';
    const inbound = '2026-03-02T12:56:49+08:00';
    // The record's first two rows alone, written `written`, so that no row is twelve hours ahead.
    const opening = (written: string) => edited(written, (record) => { record.trackDetails = record.trackDetails.slice(-2); });
    // Two and eight hours ahead, and after both clocks: rows written in one second are the script's.
    for (const written of ['2026-03-02 10:56:49', '2026-03-02 04:56:49', '2026-03-02 13:30:00']) {
      const result = parseMtscnTrack(opening(written), NUMBER, AFTER)!;
      expect(result.events!.map((event) => event.description), written).toEqual([collected]);
      expect(result, written).toMatchObject({ last_status_text: collected, written_ahead: [inbound],
        planned_events: [expect.objectContaining({ time: inbound, description: 'item inbound in sorting center' })] });
    }
    // Written apart, it is held back when it is well ahead of its clock, and a scan when it is not.
    const apart = (written: string) => edited('2026-03-01 18:20:00', (record) => {
      record.trackDetails = record.trackDetails.slice(-2);
      record.trackDetails[0]!.track_createdate = written;
    });
    expect(parseMtscnTrack(apart('2026-03-02 11:00:00'), NUMBER, AFTER)).toMatchObject({ current_stage: 'accepted', written_ahead: [inbound] });
    expect(parseMtscnTrack(apart('2026-03-02 12:50:00'), NUMBER, AFTER)!.events).toHaveLength(2);
    // Another tenant reads them as before.
    expect(parseHualeiTrack(opening('2026-03-02 10:56:49'), NUMBER, { ...MTSCN, scriptOpening: undefined }, AFTER)!.events).toHaveLength(2);
  });

  it('does not say a shipped order whose rows are gone was not scanned yet', async () => {
    const failure = (status: string, tenant = MTSCN) => {
      try {
        return parseHualeiTrack(edited(null, (record) => Object.assign(record, { trackDetails: [], businessStatusCode: status })), NUMBER, tenant, AFTER);
      } catch (error) {
        return error;
      }
    };
    expect(failure('CO')).toMatchObject({ name: 'NoHistoryError', message: 'Meiteshun Logistics no longer holds the shipment\'s scans' });
    expect((failure('CO') as NoHistoryError).reason).toBeUndefined();
    // One on its way to its first scan is listed, and so is a shipped one of another tenant.
    expect(failure('TS')).toMatchObject({ name: 'NoHistoryError', reason: 'listed' });
    expect(failure('CO', { ...MTSCN, shipped: undefined })).toMatchObject({ name: 'NoHistoryError', reason: 'listed' });
    // With rows, all ahead, it is written ahead whatever its status.
    expect(() => parseMtscnTrack(edited(null, (record) => { record.businessStatusCode = 'CO'; }), NUMBER, Date.parse('2026-03-01T00:00:00Z')))
      .toThrow(expect.objectContaining({ reason: 'written_ahead' }));
    // The tracker still knows its number.
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(json(edited(null, (record) => Object.assign(record, { trackDetails: [], businessStatusCode: 'CO' }))));
    await expect(adapter(environment(fetcher)).recognize!(NUMBER)).resolves.toMatchObject({ known: true });
  });

  it('reads rows written as they happen as wall clocks on Beijing time, holding back the rows still ahead', () => {
    const result = parseMtscnTrack(asWritten(fixture('track')), NUMBER, READ_AT)!;
    expect(result).toMatchObject({
      status: 'in_transit', current_stage: 'in_transit', current_stage_source: 'carrier_map',
      last_status_text: 'Arriving at the mail processing center', last_update: '2026-03-19T09:10:22+08:00',
      service_name: 'Synthetic Small Parcel', destination_country: 'US',
    });
    expect(result.events).toHaveLength(9);
    expect(result.events!.slice(0, 2)).toEqual([
      { time: '2026-03-19T09:10:22+08:00', description: 'Arriving at the mail processing center', location: 'Exampleshire, US', stage: 'in_transit', stage_source: 'carrier_map', written_at: '2026-03-19T09:10:22+08:00' },
      { time: '2026-03-15T14:22:36+08:00', description: 'Customs clearance completed', location: 'US', stage: 'in_transit', stage_source: 'carrier_map', written_at: '2026-03-15T14:22:36+08:00' },
    ]);
    expect(result.events!.slice(-3)).toEqual([
      { time: '2026-03-02T20:02:32+08:00', description: 'item outbound in sorting center', location: 'ShenZhen', stage: 'in_transit', stage_source: 'carrier_map', written_at: '2026-03-02T20:02:32+08:00' },
      { time: '2026-03-02T12:56:49+08:00', description: 'item inbound in sorting center', location: 'ShenZhen', stage: 'in_transit', stage_source: 'carrier_map', written_at: '2026-03-02T12:56:49+08:00' },
      {
        time: '2026-03-01T18:16:00+08:00', description: 'The package has been collected and is ready to be sent to the distribution center',
        stage: 'accepted', stage_source: 'carrier_map', written_at: '2026-03-01T18:16:00+08:00',
      },
    ]);
    expect(result.canonical_tracking_number).toBeUndefined();
    expect(result.delivery_carrier).toBeUndefined();
    // Asked by the shipper's reference, the order's own number comes back.
    expect(parseMtscnTrack(fixture('track'), REFERENCE, READ_AT)!.canonical_tracking_number).toBe(NUMBER);
  });

  it('keeps the recipient’s town and postcode from the destination rows', () => {
    const result = parseMtscnTrack(asWritten(fixture('track')), NUMBER, AFTER)!;
    expect(result).toMatchObject({ status: 'delivered', current_stage: 'delivered', last_status_text: 'Delivered', last_update: '2026-03-27T21:51:15+08:00' });
    expect(result.events!.slice(0, 3)).toEqual([
      { time: '2026-03-27T21:51:15+08:00', description: 'Delivered', location: 'Sampletown, 99999-0000', stage: 'delivered', stage_source: 'carrier_map', written_at: '2026-03-27T21:51:15+08:00' },
      { time: '2026-03-25T14:22:41+08:00', description: 'package is on the way', location: 'Sampletown, 99999-0000, US', stage: 'in_transit', stage_source: 'carrier_map', written_at: '2026-03-25T14:22:41+08:00' },
      {
        time: '2026-03-22T14:36:40+08:00', description: 'Arrive at the sorting and distribution center', location: 'Sampletown, 99999-0000, US',
        stage: 'in_transit', stage_source: 'carrier_map', written_at: '2026-03-22T14:36:40+08:00',
      },
    ]);
    expect(result.events!.every((event) => event.stage_source === 'carrier_map')).toBe(true);
  });

  it('splits only a place it can read, and leaves other text whole', () => {
    expect(splitMtscnRow('Hong Kong,Leaving the terminal, the airline will take off', '')).toEqual({ content: 'Leaving the terminal, the airline will take off', location: 'Hong Kong' });
    expect(splitMtscnRow('GB,Arriving at the mail processing centerENG', '')).toEqual({ content: 'Arriving at the mail processing center', location: 'ENG, GB' });
    expect(splitMtscnRow('GB,Delivered Sampletown,AB1 2CD', '')).toEqual({ content: 'Delivered', location: 'Sampletown, AB1 2CD, GB' });
    expect(splitMtscnRow('Not Delivered', '')).toEqual({ content: 'Not Delivered', location: '' });
    expect(splitMtscnRow('Delivered to a neighbour', '')).toEqual({ content: 'Delivered to a neighbour', location: '' });
    // A wording the script did not have: its country code and the postcode.
    expect(splitMtscnRow('US,Returned to sender Sampletown,99999', '')).toEqual({ content: 'Returned to sender Sampletown', location: '99999, US' });
    expect(splitMtscnRow('Returned, address unknown', '')).toEqual({ content: 'Returned, address unknown', location: '' });
  });

  it('settles a number the interface holds no row for on the tracking page', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValueOnce(json(fixture('no-track'))).mockResolvedValueOnce(html(page('page')));
    const result = await adapter(environment(fetcher)).track({ number: REFERENCE });
    expect(result).toMatchObject({ canonical_tracking_number: NUMBER, destination_country: 'US' });
    expect(result.receiver_name).toBe('Synthetic Recipient');
    expect(fetcher.mock.calls.map(([url, init]) => [String(url), init?.method])).toEqual([
      [`${MTSCN_ORIGIN}/selectTrack.htm?documentCode=${REFERENCE}`, 'GET'],
      [`${MTSCN_ORIGIN}/trackIndex.htm`, 'POST'],
    ]);
    expect(String(fetcher.mock.calls[1]![1]!.body)).toBe(`documentCode=${REFERENCE}%0D%0A`);
    expect(parseMtscnPage(page('page'), NUMBER, READ_AT).events).toEqual([
      { time: '2026-03-07T10:30:00+08:00', description: 'item outbound in sorting center', stage: 'in_transit', stage_source: 'carrier_map' },
      { time: '2026-03-04T13:20:00+08:00', description: 'item inbound in sorting center', stage: 'in_transit', stage_source: 'carrier_map' },
      {
        time: '2026-03-02T20:30:00+08:00', description: 'The package has been collected and is ready to be sent to the distribution center',
        stage: 'accepted', stage_source: 'carrier_map',
      },
    ]);
  });

  it('holds back a delivery row the page shows, since it shows no creation times', () => {
    const row = (clock: string, wording: string) => `<tr><td>${clock}</td><td></td><td>${wording}</td></tr>`;
    const delivered = page('page').replace('<table style="table-layout:fixed;display: inline-table;">',
      (table) => table + row('2026-03-15 10:00:00', 'US,Delivered Sampletown,99999'));
    const result = parseMtscnPage(delivered, NUMBER, READ_AT);
    expect(result).toMatchObject({ current_stage: 'in_transit', last_status_text: 'item outbound in sorting center', written_ahead: ['2026-03-15T10:00:00+08:00'] });
    expect(result.events).toEqual(parseMtscnPage(page('page'), NUMBER, READ_AT).events);
  });

  it('reads only the page that echoes the number as not found, and a block page as no answer', async () => {
    const unknown = vi.fn<typeof fetch>().mockResolvedValueOnce(json(fixture('no-track'))).mockResolvedValueOnce(html(page('page-unknown')));
    await expect(adapter(environment(unknown)).track({ number: 'AMTS990000002FS' })).rejects.toMatchObject({ kind: 'not_found' });
    expect(() => parseMtscnPage(page('page-unknown'), 'AMTS990000003FS', READ_AT)).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    const recognized = vi.fn<typeof fetch>().mockResolvedValueOnce(json(fixture('no-track'))).mockResolvedValueOnce(html(page('page-unknown')));
    await expect(adapter(environment(recognized)).recognize!('AMTS990000002FS')).resolves.toEqual({ known: false });
    const blocked = vi.fn<typeof fetch>().mockResolvedValue(html('<html><title>Just a moment...</title></html>'));
    await expect(adapter(environment(blocked)).track({ number: NUMBER })).rejects.toMatchObject({ kind: 'challenge' });
    const malformed = vi.fn<typeof fetch>().mockResolvedValue(html('<html><body>Service Unavailable</body></html>'));
    await expect(adapter(environment(malformed)).track({ number: NUMBER })).rejects.toMatchObject({ kind: 'schema' });
  });

  it('maps every wording it lists by wording alone, and the app reads the map', () => {
    for (const entry of statuses.entries) expect(statusMap.stage(null, normalizeStatusWording(entry.wording)), entry.wording).toBe(entry.stage);
    expect(statusMapAnswer({ carrier: 'mtscn', providerCode: null, description: 'Customs clearanceisin progress' })).toEqual({ kind: 'mapped', stage: 'customs' });
    expect(statusMapAnswer({ carrier: 'mtscn', providerCode: null, description: '合成的记录' })).toEqual({ kind: 'unknown' });
    expect(carrier.portal.url).toBe('http://182.254.194.208:8082/trackIndex.htm?documentCode={trackingNumber}');
    expect(carrier.portal).not.toHaveProperty('canaryUrl');
  });

  it('is the carrier 17TRACK names MTSCN, and its numbers name it', () => {
    expect(isKnownCarrierName('MTSCN')).toBe(true);
    expect(carrierIdFromName('MTSCN')).toBe('mtscn');
    expect(carrierIdFromName('Meiteshun')).toBe('mtscn');
    expect(carrierIdFromName('MTS')).toBeUndefined();
    expect(detectCarrierMatch(NUMBER)).toMatchObject({ carrier: 'mtscn', confidence: 'high' });
  });

  it('suggests itself for a shipper’s reference of N, the order’s date and time and seven digits, and preflight asks it', () => {
    const reference = 'N209912312359599999999';
    expect(detectCarrierMatch(reference)).toMatchObject({ carrier: 'unknown', confidence: 'low', candidates: ['mtscn'] });
    expect(recognitionAskedCarriers(reference)).toEqual(['mtscn']);
    // Not a date and a time, one digit short or long, or another letter.
    for (const number of ['N209913312359599999999', 'N209912322359599999999', 'N209912312459599999999', 'N209912312360599999999',
      'N20991231235959999999', 'N2099123123595999999999', 'M209912312359599999999', 'N199912312359599999999']) {
      expect(detectCarrierMatch(number).candidates ?? [], number).not.toContain('mtscn');
    }
  });
});
