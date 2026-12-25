import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { adapter, TENANT } from './adapter.js';
import { avantageLookup, parseAvantageReply } from './avantage.js';
import { statusMap } from './status.js';

const fixture = (name: string) => readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8');
const found = fixture('found.html');
const missing = fixture('not-found.html');
const NUMBER = '68720260306';
const UNKNOWN = '68712345675';
const parse = (body: string, number = NUMBER, now = Date.parse('2026-03-10T00:00:00Z')) => parseAvantageReply(TENANT, body, number, now);
const environment = (fetcher: typeof fetch) => ({ fetcher, recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });
// The status rows the stylesheet writes, one per status, and the page's console log of the service's reply.
const STATUS_ROWS = /<tr><td colspan="2">[\s\S]*?<\/td><\/tr>/g;
const statuses = (body: string) => body.match(STATUS_ROWS)!;
const withStatuses = (rows: readonly string[]) => {
  let index = 0;
  return found.replace(STATUS_ROWS, () => (index++ === 0 ? rows.join('') : ''));
};
const withoutLog = (body: string) => body.replace(/<script>[\s\S]*?<\/script>/g, '');

describe('Aloha Air Cargo', () => {
  it('reads the statuses newest first at their stations\' wall clocks, by the code the stylesheet words', () => {
    const result = parse(found);
    expect(result.events!.map(({ local_time, provider_code, location, stage, description }) => [local_time, provider_code, location, stage, description])).toEqual([
      ['2026-03-03T10:12:00', 'DLV', 'OGG', 'delivered', '3 piece(s) [120 lb] delivered to OGG'],
      ['2026-03-03T07:05:00', 'NFD', undefined, 'ready_for_pickup', '3 piece(s) [120 lb] customer notified'],
      ['2026-03-02T21:30:00', 'RCF', 'OGG', 'in_transit', '3 piece(s) [120 lb] checked in at OGG'],
      ['2026-03-02T20:52:00', 'FAR', 'OGG', 'in_transit', '3 piece(s) [120 lb] flight arrived to OGG'],
      ['2026-03-02T20:10:00', 'DEP', 'HNL', 'in_transit', '3 piece(s) [120 lb] departed from HNL to OGG'],
      ['2026-03-02T17:45:00', 'MAN', 'HNL', undefined, '3 piece(s) [120 lb] manifested in HNL'],
      ['2026-03-02T13:40:00', 'RCS', 'HNL', 'accepted', '3 piece(s) [120 lb] accepted at HNL'],
      ['2026-03-02T08:15:00', 'BKD', 'HNL', 'registered', '3 piece(s) [120 lb] booked at HNL'],
    ]);
    expect(result).toMatchObject({ status: 'delivered', current_stage: 'delivered', current_stage_source: 'carrier_map', provider_code: 'DLV',
      last_status_text: '3 piece(s) [120 lb] delivered to OGG', last_update: null, last_update_local: '2026-03-03T10:12:00', expected_delivery: null });
    expect(result.events!.every((event) => !event.time)).toBe(true);
    expect(result.weight_kg).toBe(54.431);
    for (const gross of ['', ' lb', '0 lb', '120 kg', 'x lb']) {
      expect(parse(found.replace('<td>120 lb</td>', `<td>${gross}</td>`)), gross).not.toHaveProperty('weight_kg');
    }
    // The waybill's description and route are not kept.
    expect(JSON.stringify(result)).not.toMatch(/GENERAL CARGO|KAHULUI/);
    expect(statusMap.stage('MAN', 'synthetic')).toBeUndefined();
    expect(statusMap.gaps.map(({ code }) => code)).toEqual(['MAN', 'TRM']);
  });

  it('orders statuses of the same minute as they happen, whatever the reply\'s order, and drops repeated rows', () => {
    const rows = statuses(found);
    const reversed = parse(withStatuses([...rows].reverse()));
    expect(reversed.events).toEqual(parse(found).events);
    const sameMinute = rows.map((row) => row.replace(/\d{2}MAR26\s+\d{2}:\d{2}/, '03MAR26 10:12'));
    expect(parse(withStatuses([...sameMinute, sameMinute[0]!].reverse())).events!.map(({ provider_code }) => provider_code))
      .toEqual(['DLV', 'NFD', 'RCF', 'FAR', 'DEP', 'MAN', 'RCS', 'BKD']);
  });

  it('reads the transfer wordings, and a delivery away from the destination or of part of the pieces as not delivered', () => {
    const rows = statuses(found);
    const transfer = [rows[0], rows[1]!, rows[1]!.replace('13:40', '15:00').replace('accepted at HNL', 'transfer manifested in HNL'),
      rows[1]!.replace('13:40', '16:00').replace('accepted at HNL', 'transferred in HNL')];
    expect(parse(withStatuses(transfer)).events!.slice(0, 2).map(({ provider_code, stage }) => [provider_code, stage]))
      .toEqual([['TFD', 'in_transit'], ['TRM', undefined]]);
    const elsewhere = parse(withStatuses(rows.map((row) => row.replace('delivered to OGG', 'delivered to LNY'))));
    expect(elsewhere.events![0]).toMatchObject({ provider_code: 'DLV', stage: 'in_transit', location: 'LNY' });
    expect(elsewhere).toMatchObject({ current_stage: 'in_transit', provider_code: 'DLV' });
    const part = rows.map((row) => row.replace('3 piece(s) [120 lb] delivered', '1 piece(s) [40 lb] delivered'));
    expect(parse(withStatuses(part))).toMatchObject({ current_stage: 'ready_for_pickup', provider_code: 'NFD', status: 'out_for_delivery' });
    const rest = rows[7]!.replace('10:12', '15:30').replace('3 piece(s) [120 lb] delivered', '2 piece(s) [80 lb] delivered');
    expect(parse(withStatuses([...part, rest]))).toMatchObject({ current_stage: 'delivered', last_update_local: '2026-03-03T15:30:00' });
    // Blank pieces and weight leave the wording's places empty.
    const blank = parse(withStatuses([rows[0].replace('3 piece(s) [120 lb]', ' piece(s) [ lb]')]));
    expect(blank.events![0]).toMatchObject({ provider_code: 'BKD', description: 'piece(s) [ lb] booked at HNL', stage: 'registered' });
  });

  it('reads each date layout an airline system writes, and refuses any other', () => {
    const dated = (first: string, second: string, now?: number) => parse(found.replaceAll('02MAR26', first).replaceAll('03MAR26', second), NUMBER, now)
      .events!.map(({ local_time }) => local_time);
    const expected = parse(found).events!.map(({ local_time }) => local_time);
    for (const [first, second] of [['02MAR2026', '03MAR2026'], ['02-Mar-2026', '03-Mar-2026'], ['2 MAR 26', '3 MAR 26'], ['2026-03-02', '2026-03-03'],
      ['20260302', '20260303'], ['03/02/2026', '03/03/2026'], ['3/2/26', '3/3/26'], ['02MAR', '03MAR']]) {
      expect(dated(first!, second!), first).toEqual(expected);
    }
    // A date without a year is the latest such day up to the day after the read.
    expect(dated('02MAR', '03MAR', Date.parse('2026-03-02T22:00:00Z'))).toEqual(expected);
    expect(dated('02MAR', '03MAR', Date.parse('2026-03-01T00:00:00Z'))[0]).toBe('2025-03-03T10:12:00');
    for (const date of ['2026.03.02', '02/30/2026', '13/02/2026', '30FEB26', '02XYZ26', 'MAR 02', '2026-3-2', '45071']) {
      expect(() => parse(found.replaceAll('02MAR26', date)), date).toThrow(expect.objectContaining({ kind: 'schema' }));
    }
    expect(() => parse(found.replace(/08:15/, ':'))).toThrow(expect.objectContaining({ kind: 'schema' }));
    expect(() => parse(found.replace(/08:15/, '24:15'))).toThrow(expect.objectContaining({ kind: 'schema' }));
  });

  it('reads the empty table as not found when the service says the waybill does not exist, and as inconclusive for another error', () => {
    expect(() => parse(missing, UNKNOWN)).toThrow(expect.objectContaining({ kind: 'not_found' }));
    // The page asked the service for another number.
    expect(() => parse(missing, '68700000000')).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    // Without the console log the empty table alone is the tracker's not-found answer, as Northern Air Cargo's page gives it.
    expect(() => parse(withoutLog(missing), '68700000000')).toThrow(expect.objectContaining({ kind: 'not_found' }));
    for (const errors of ['<ENTRY><ERRCD>S001</ERRCD><ERRTX>SYSTEM ERROR</ERRTX></ENTRY>', '',
      '<ENTRY><ERRCD>P251</ERRCD></ENTRY><ENTRY><ERRCD>S001</ERRCD></ENTRY>']) {
      const body = missing.replace(/<SVCERROR>[\s\S]*<\/SVCERROR>/, `<SVCERROR>${errors}</SVCERROR>`);
      expect(() => parse(body, UNKNOWN), errors).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    }
    expect(() => parse(missing.replace(/<SVCERROR>[\s\S]*<\/SVCERROR>/, ''), UNKNOWN)).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
  });

  it('reads a named waybill without statuses as no history, and another waybill or an unnamed one with statuses as inconclusive', () => {
    const named = withoutLog(missing).replace('<td id="awbresponse"/>', `<td id="awbresponse">${NUMBER}</td>`);
    expect(() => parse(named)).toThrow(expect.objectContaining({ name: 'NoHistoryError', reason: 'listed' }));
    expect(() => parse(found.replace('>68720260306</td>', '>687-2026 0306</td>'))).not.toThrow();
    expect(() => parse(found.replace('>68720260306</td>', '>20260306</td>'))).not.toThrow();
    expect(() => parse(withStatuses([]))).toThrow(expect.objectContaining({ name: 'NoHistoryError' }));
    expect(() => parse(found.replace('>68720260306</td>', '>68720260310</td>'))).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    expect(() => parse(found.replace('>68720260306</td>', '></td>'))).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    expect(() => parse(found.replace("D AWB Number68720260306'", "D AWB Number68720260310'"))).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
  });

  it('refuses replies it cannot read, and does not read a failure or a verification page as a missing waybill', () => {
    for (const body of ['', '<html><body>Shipment tracking</body></html>', found.replace('booked at HNL', 'weighed at HNL'),
      found.replace('<th>Waybill</th>', '<th>Air Waybill</th>'), withoutLog(missing).replace('Invalid Air Waybill', 'Try again later'),
      found.replace('3 piece(s) [120 lb] booked', 'booked'), found.replace('<tr><th>Created</th>', '<tr><td>x</td><td>y</td></tr><tr><th>Created</th>'),
      found + found, 'x'.repeat(300 * 1024)]) {
      expect(() => parse(body), body.slice(0, 60)).toThrow(expect.objectContaining({ kind: 'schema' }));
    }
    expect(() => parse('Something went wrong')).toThrow(expect.objectContaining({ kind: 'transport' }));
    expect(() => parse('<html><head><title>Just a moment...</title></head></html>')).toThrow(expect.objectContaining({ kind: 'challenge' }));
  });

  it('posts the waybill alone as the tracking page does, and treats another HTTP answer as an unavailable tracker', async () => {
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async () => new Response(missing, { status: 200 }));
    const tracker = adapter(environment(fetcher));
    await expect(tracker.track({ number: '687-1234 5675' })).rejects.toMatchObject({ kind: 'not_found' });
    await expect(tracker.recognize!(UNKNOWN)).resolves.toEqual({ known: false });
    const [url, init] = fetcher.mock.calls[0]!;
    expect(String(url)).toBe(avantageLookup(TENANT));
    expect(String(url)).toBe('https://www.alohaaircargo.com/wp-content/themes/avantage-aac/awb.php');
    expect(init).toMatchObject({ method: 'POST', headers: expect.objectContaining({ 'X-Requested-With': 'XMLHttpRequest' }) });
    expect(String(init!.body)).toBe(`s=&airwaybillnumber=${UNKNOWN}`);
    // The serial alone takes the airline's prefix.
    await expect(tracker.track({ number: '12345675' })).rejects.toMatchObject({ kind: 'not_found' });
    expect(String(fetcher.mock.calls.at(-1)![1]!.body)).toBe(`s=&airwaybillnumber=${UNKNOWN}`);
    const answered = vi.fn<typeof fetch>().mockImplementation(async () => new Response(found, { status: 200 }));
    await expect(adapter(environment(answered)).recognize!(NUMBER)).resolves.toMatchObject({ known: true, finished: true });
    await expect(adapter(environment(answered)).track({ number: NUMBER })).resolves.toMatchObject({ current_stage: 'delivered' });
    for (const number of ['34512345675', '68712345670', '6871234567', 'ABC12345675', '687123456755']) {
      await expect(tracker.track({ number }), number).rejects.toMatchObject({ kind: 'invalid_input' });
      await expect(tracker.recognize!(number), number).resolves.toEqual({ known: false });
    }
    const throttled = vi.fn<typeof fetch>().mockResolvedValue(new Response('', { status: 429 }));
    await expect(adapter(environment(throttled)).track({ number: NUMBER })).rejects.toMatchObject({ kind: 'rate_limited' });
    for (const status of [302, 403, 404]) {
      const moved = vi.fn<typeof fetch>().mockResolvedValue(new Response('', { status }));
      await expect(adapter(environment(moved)).track({ number: NUMBER }), String(status)).rejects.toMatchObject({ kind: 'transport' });
    }
  });
});
