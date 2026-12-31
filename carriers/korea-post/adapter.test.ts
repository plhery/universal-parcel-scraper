import { readFileSync } from 'node:fs';
import { load } from 'cheerio';
import { DateTime } from 'luxon';
import { describe, expect, it, vi } from 'vitest';
import { finishAdapterAnswer } from '../../core/adapter/run.js';
import { recognitionAskedCarriers, recognitionCandidates } from '../../core/catalog/recognition.js';
import { statusMapAnswer } from '../../core/catalog/statusMaps.js';
import { normalizeCarrierResult } from '../../core/result/index.js';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { dateLocalClocks } from '../../places/clocks.js';
import { adapter, KoreaPostTracker, parse } from './adapter.js';
import { statusMap } from './status.js';
import { viewerText } from '../../testing/viewerText.js';

const NUMBER = 'EE000000005KR';
const DOMESTIC = '6000000000000';
const fixture = (name = 'delivered') => readFileSync(new URL(`./fixtures/${name}.html`, import.meta.url), 'utf8');

/** The fixture's history with the country its posting states, and the office a second scan names. */
const posted = (country: string, office = '') => {
  const $ = load(fixture());
  const rows = $('table').last().find('tbody tr');
  rows.eq(0).find('td').eq(3).html(`<p>Posting office zip code : 00000</p><p>Transit or Destination country : ${country} </p>`);
  if (office) { rows.eq(1).find('td').eq(1).text('Arrival at inward office of exchange'); rows.eq(1).find('td').eq(2).text(office); }
  const { destination_country, destination_country_name } = parse($.html(), NUMBER);
  return { destination_country, destination_country_name };
};
/** The answer to a history of these scans, each a clock, a status and an office, oldest first as the page lists them. */
const history = (scans: string[][]) => {
  const $ = load(fixture());
  const body = $('table').last().find('tbody');
  const template = body.find('tr').first();
  body.empty();
  for (const scan of scans) {
    const row = template.clone();
    scan.forEach((text, index) => row.find('td').eq(index).text(text));
    body.append(row);
  }
  return parse($.html(), NUMBER);
};

describe('Korea Post international history', () => {
  it('binds the requested table, reverses portal order and retains the destination post’s wall clocks', () => {
    const result = normalizeCarrierResult(parse(fixture(), NUMBER));
    expect(result).toMatchObject({ status: 'delivered', current_stage: 'delivered', last_update: null, receiver_name: 'PRIVATE_RECIPIENT', service_name: 'EMS' });
    expect(result.events).toHaveLength(5);
    expect(result.events?.[0]).toMatchObject({ local_time: '2026-03-05T11:30:00', description: 'Delivery complete' });
    expect(result.events?.map((event) => event.stage)).toEqual(['delivered', 'failed_attempt', 'customs', 'in_transit', 'accepted']);
    expect(result.events?.[1]?.description).toBe('Unsuccessful delivery (Reason : Example addressee absent)');
    expect(statusMap.stage(null, 'unsuccessful delivery (reason : example addressee absent)')).toBe('failed_attempt');
    expect(result.events?.map((event) => event.time ?? null)).toEqual([null, null, null, null, '2026-03-01T08:10:00+09:00']);
    expect(JSON.stringify({ ...result, receiver_name: undefined })).not.toContain('PRIVATE');
    expect(result.signed_by).toBeUndefined();
    expect(result.delivered_at).toBeUndefined();
    expect(result.timezone).toBeUndefined();
  });

  it('reads the addressee above its date and who took a delivered parcel from its details', () => {
    const $ = load(fixture());
    $('table').first().find('tbody td').eq(2).html(' SAMPLE A*****E <br/> 05-Mar-2026 ');
    const details = $('table').last().find('tbody tr').last().find('td').last();
    details.html('<p>Recipient : SAMPLE SIGNER (SELF)</p><p>Result : <span>Delivery complete</span></p>');
    expect(parse($.html(), NUMBER)).toMatchObject({ receiver_name: 'SAMPLE A*****E', signed_by: 'SAMPLE SIGNER (SELF)' });
    // The page leaves the recipient's brackets empty when the delivering post names nobody.
    details.html('<p>Recipient : ()</p><p>Result : <span>Delivery complete</span></p>');
    expect(parse($.html(), NUMBER).signed_by).toBeUndefined();
    // A recipient counts only on the delivery.
    details.html('<p>Recipient : SAMPLE SIGNER</p>');
    $('table').last().find('tbody tr').last().remove();
    expect(parse($.html(), NUMBER).signed_by).toBeUndefined();
  });

  it('requires an exact unique identity in the result table rather than the form', () => {
    const html = fixture().replace(NUMBER, 'EE000000014KR');
    expect(() => parse(`<input value="${NUMBER}">${html}`, NUMBER)).toThrow('different or ambiguous');
    const $ = load(fixture());
    $('body').append($('table[summary="Basic Information"]').clone());
    expect(() => parse($.html(), NUMBER)).toThrow('different or ambiguous');
  });

  it('only accepts the exact identity-bound missing-item row', () => {
    expect(() => parse(fixture('not-found'), NUMBER)).toThrow(expect.objectContaining({ kind: 'not_found' }));
    expect(() => parse(fixture('not-found').replace('is not found.', 'is temporarily unavailable.'), NUMBER))
      .toThrow(expect.objectContaining({ kind: 'schema' }));
    expect(() => parse(fixture('not-found').replace('Your item number <strong>EE000000005KR</strong>', 'Your item number <strong>EE000000014KR</strong>'), NUMBER))
      .toThrow(expect.objectContaining({ kind: 'schema' }));
  });

  it.each(['date', 'header', 'empty', 'cell'])('rejects an invalid %s rather than promoting an older scan', (mode) => {
    const $ = load(fixture());
    const history = $('table').last();
    if (mode === 'date') history.find('tbody tr').last().find('td').first().text('12:20 30-Feb-2026');
    if (mode === 'header') history.find('th').first().text('Changed Date');
    if (mode === 'empty') history.find('tbody').empty();
    if (mode === 'cell') history.find('tbody tr').last().find('td').last().remove();
    expect(() => parse($.html(), NUMBER)).toThrow();
  });

  it('dates a Korean item’s scans in Korea on Korea’s clock until it leaves, whatever its offices’ names', () => {
    const $ = load(fixture());
    const body = $('table').last().find('tbody');
    const template = body.find('tr').first();
    const scans = [['08:10 01-Mar-2026', 'Posting/Collection', 'DHAKA'], ['11:40 01-Mar-2026', 'Departure from inward office of exchange', 'DHAKA'],
      ['18:20 01-Mar-2026', 'Arrival at outward office of exchange', 'EXAMPLE OFFICE'], ['23:05 01-Mar-2026', 'Received by Air carriers', 'INCHEON'],
      ['09:30 02-Mar-2026', 'Departure from the Airport', 'INCHEON'], ['06:00 02-Mar-2026', 'Arrival at transit office of exchange', 'EXAMPLE CITY'],
      ['14:30 02-Mar-2026', 'Arrival at Destination Airport', 'EXAMPLE CITY']];
    body.empty();
    for (const [clock, status, office] of scans) {
      const row = template.clone();
      row.find('td').eq(0).text(clock!);
      row.find('td').eq(1).text(status!);
      row.find('td').eq(2).text(office!);
      body.append(row);
    }
    const clocks = (html: string, number = NUMBER) => parse(html.replaceAll(NUMBER, number), number).events!
      .map((event) => [event.time ?? `local ${event.local_time}`, event.time_zone, event.time_zone_basis]);
    const seoul = (time: string) => [time, 'Asia/Seoul', 'carrier'];
    // After the departure from the airport, a transit office's scan keeps its wall clock, as does the delivering post's arrival.
    expect(clocks($.html())).toEqual([['local 2026-03-02T14:30:00', undefined, undefined], ['local 2026-03-02T06:00:00', undefined, undefined],
      seoul('2026-03-02T09:30:00+09:00'), seoul('2026-03-01T23:05:00+09:00'), seoul('2026-03-01T18:20:00+09:00'), seoul('2026-03-01T11:40:00+09:00'),
      seoul('2026-03-01T08:10:00+09:00')]);
    // Still in Korea, its newest scan dates the item.
    body.find('tr').slice(4).remove();
    expect(parse($.html(), NUMBER)).toMatchObject({ last_status_text: 'Received by Air carriers', last_update: '2026-03-01T23:05:00+09:00' });
    // An item posted abroad keeps the portal's wall clocks until it reaches Korea.
    expect(clocks($.html(), 'EE000000005CN').every(([time]) => time!.startsWith('local '))).toBe(true);
    const deliver = (rows: string[][]) => {
      body.empty();
      for (const [clock, status, office] of rows) {
        const row = template.clone();
        row.find('td').eq(0).text(clock!);
        row.find('td').eq(1).text(status!);
        row.find('td').eq(2).text(office!);
        body.append(row);
      }
      return $.html();
    };
    const round = [['08:26 05-Mar-2026', 'Delivery preparation', 'CN.EXAMPLE'], ['08:52 05-Mar-2026', 'Delivery complete', 'CN.EXAMPLE']];
    expect(clocks(deliver([['18:00 01-Mar-2026', 'Ready for dispatch', 'CNTAOD'], ['13:41 04-Mar-2026', 'Arrival at inward office of exchange', 'INTERNATIONAL POST OFFICE'],
      ...round]), 'EE000000005CN')).toEqual([seoul('2026-03-05T08:52:00+09:00'), seoul('2026-03-05T08:26:00+09:00'), seoul('2026-03-04T13:41:00+09:00'),
      ['local 2026-03-01T18:00:00', undefined, undefined]]);
    // One sent out of Korea again is off its clock from the next post's scans on.
    expect(clocks(deliver([['13:41 04-Mar-2026', 'Arrival at inward office of exchange', 'INTERNATIONAL POST OFFICE'], ['09:00 05-Mar-2026', 'Departure from outward office of exchange', 'INTERNATIONAL POST OFFICE'],
      ['12:00 05-Mar-2026', 'Handed over to a transport company', 'INTERNATIONAL POST OFFICE'], ['15:00 05-Mar-2026', 'Departure from the Airport', 'INCHEON'],
      ['20:00 06-Mar-2026', 'Arrival at Destination Airport', 'CNTAOD']]), 'EE000000005CN')).toEqual([['local 2026-03-06T20:00:00', undefined, undefined],
      seoul('2026-03-05T15:00:00+09:00'), seoul('2026-03-05T12:00:00+09:00'), seoul('2026-03-05T09:00:00+09:00'), seoul('2026-03-04T13:41:00+09:00')]);
    // One posted and delivered in Korea never leaves it, and its delivery is dated there too.
    expect(clocks(deliver(round))).toEqual([seoul('2026-03-05T08:52:00+09:00'), seoul('2026-03-05T08:26:00+09:00')]);
    expect(parse($.html(), NUMBER).events?.map((event) => event.stage)).toEqual(['delivered', 'out_for_delivery']);
    // An office written as its province's code and its town is in Korea, not in the country of those letters.
    expect(parse($.html(), NUMBER).events?.map((event) => event.location)).toEqual(['EXAMPLE, KR', 'EXAMPLE, KR']);
  });

  it('reads an item sent back as returned once its sender has it, on Korea’s clock from its own office of exchange on', () => {
    const history = (number: string, ...scans: string[][]) => {
      const $ = load(fixture());
      const body = $('table').last().find('tbody');
      const template = body.find('tr').first();
      body.empty();
      for (const [clock, status, office, details = ''] of scans) {
        const row = template.clone();
        for (const [index, text] of [clock, status, office, details].entries()) row.find('td').eq(index).text(text!);
        body.append(row);
      }
      return parse($.html().replaceAll(NUMBER, number), number);
    };
    const read = (result: ReturnType<typeof parse>) => result.events!.map((event) => [event.description!.replace(/ \(.*/, ''), event.stage, event.provider_leg, event.time_zone]).reverse();
    const abroad = [['08:10 01-Mar-2026', 'Posting/Collection', 'SAMPLE OFFICE'], ['15:00 02-Mar-2026', 'Departure from the Airport', 'INCHEON'],
      ['09:00 04-Mar-2026', 'Arrival at inward office of exchange', 'DEFRAA'], ['12:20 06-Mar-2026', 'Unsuccessful delivery', '10000', 'Reason : Unclaimed by addressee']];
    const home = [['13:40 20-Mar-2026', 'Arrival at inward office of exchange', 'INTERNATIONAL POST OFFICE'], ['08:26 22-Mar-2026', 'Delivery preparation', 'SAMPLE OFFICE'],
      ['11:05 22-Mar-2026', 'Delivery complete', 'INCHEON', 'Recipient : SAMPLE SIGNER']];
    // Sent back by the office abroad, whose scan stays on its own clock.
    const returned = history(NUMBER, ...abroad, ['10:00 16-Mar-2026', 'Return to sender', '10000'], ...home);
    expect(returned).toMatchObject({ status: 'exception', current_stage: 'returned', destination_country: 'DE', last_update: '2026-03-22T11:05:00+09:00' });
    expect(returned.signed_by).toBeUndefined();
    expect(read(returned).slice(3)).toEqual([['Unsuccessful delivery', 'failed_attempt', undefined, undefined], ['Return to sender', 'exception', 'return', undefined],
      ['Arrival at inward office of exchange', 'exception', 'return', 'Asia/Seoul'], ['Delivery preparation', 'exception', 'return', 'Asia/Seoul'],
      ['Delivery complete', 'returned', 'return', 'Asia/Seoul']]);
    // The scan made at Korea's own office of exchange is on Korea's clock.
    const recorded = ['13:40 20-Mar-2026', 'Return to sender', 'INTERNATIONAL POST OFFICE'];
    expect(read(history(NUMBER, ...abroad, recorded, home[2]!)).slice(4)).toEqual([['Return to sender', 'exception', 'return', 'Asia/Seoul'],
      ['Delivery complete', 'returned', 'return', 'Asia/Seoul']]);
    // Delivered where the return was announced: the recipient has it.
    expect(history(NUMBER, ...abroad, ['10:00 16-Mar-2026', 'Return to sender', '10000'], ['16:00 16-Mar-2026', 'Delivery complete', '10000']))
      .toMatchObject({ status: 'delivered', current_stage: 'delivered' });
    // Sent out again from Korea.
    const again = history(NUMBER, ...abroad, recorded, ['18:00 23-Mar-2026', 'Departure from the Airport', 'INCHEON'], ['09:00 25-Mar-2026', 'Arrival at inward office of exchange', 'DEFRAA'],
      ['12:00 26-Mar-2026', 'Delivery complete', '10000']);
    expect(again).toMatchObject({ status: 'delivered', current_stage: 'delivered', last_update: null });
    expect(read(again).slice(4)).toEqual([['Return to sender', 'exception', undefined, 'Asia/Seoul'], ['Departure from the Airport', 'in_transit', undefined, 'Asia/Seoul'],
      ['Arrival at inward office of exchange', 'in_transit', undefined, undefined], ['Delivery complete', 'delivered', undefined, undefined]]);
    // One from abroad goes back by leaving Korea.
    expect(read(history('EE000000005CN', home[0]!, ['10:00 24-Mar-2026', 'Return to sender', 'SAMPLE OFFICE'], ['18:00 25-Mar-2026', 'Departure from the Airport', 'INCHEON'],
      ['12:00 28-Mar-2026', 'Delivery complete', '100000'])).slice(1)).toEqual([['Return to sender', 'exception', 'return', 'Asia/Seoul'],
      ['Departure from the Airport', 'exception', 'return', 'Asia/Seoul'], ['Delivery complete', 'returned', 'return', undefined]]);
  });

  it('reads a forwarder taking the item over and its loadings as transit, and sea mail’s sailing schedule as notices that keep the stage', () => {
    const posted = [['08:10 01-Mar-2026', 'Posting/Collection', 'SAMPLE OFFICE'], ['22:52 01-Mar-2026', 'Handed over to a transport company', 'INTERNATIONAL POST OFFICE']];
    const forwarded = history([...posted, ['13:06 02-Mar-2026', 'Handed over to Forwarder', ''], ['16:42 02-Mar-2026', 'Loaded', '']]);
    expect(forwarded.events?.map((event) => event.stage)).toEqual(['in_transit', 'in_transit', 'in_transit', 'accepted']);
    expect(forwarded).toMatchObject({ status: 'in_transit', current_stage: 'in_transit' });
    const sailing = history([['08:10 01-Mar-2026', 'Posting/Collection', 'SAMPLE OFFICE'], ['10:15 02-Mar-2026', 'Ready for dispatch', 'SAMPLE I.P.O'],
      ['10:53 15-Mar-2026', 'Expected departure date from the port', ''], ['10:53 20-Apr-2026', 'Expected arrival time to the port', '']]);
    expect(sailing.events?.map((event) => [event.description, event.stage, event.stage_source])).toEqual([
      ['Expected arrival time to the port', 'in_transit', 'none'], ['Expected departure date from the port', 'in_transit', 'none'],
      ['Ready for dispatch', 'in_transit', undefined], ['Posting/Collection', 'accepted', undefined]]);
    expect(sailing).toMatchObject({ status: 'in_transit', current_stage: 'in_transit', last_status_text: 'Expected arrival time to the port' });
    // Before the item leaves, the newest scan's stage stands under the schedule.
    const accepted = history([['08:10 01-Mar-2026', 'Posting/Collection', 'SAMPLE OFFICE'], ['10:53 15-Mar-2026', 'Expected departure date from the port', '']]);
    expect(accepted).toMatchObject({ status: 'in_transit', current_stage: 'accepted' });
    expect(accepted.events?.[0]).toMatchObject({ stage: 'accepted', stage_source: 'none' });
    for (const description of ['Expected departure date from the port', 'Expected arrival time to the port']) {
      expect(statusMapAnswer({ carrier: 'korea-post', description }), description).toMatchObject({ kind: 'intentional_gap' });
    }
    expect(statusMapAnswer({ carrier: 'korea-post', description: 'Handed over to Forwarder' })).toEqual({ kind: 'mapped', stage: 'in_transit' });
    expect(statusMapAnswer({ carrier: 'korea-post', description: 'Released from Customs' })).toEqual({ kind: 'mapped', stage: 'in_transit' });
    // An arrival the ship is still due to make is held back until its date.
    const ahead = DateTime.now().setZone('Asia/Seoul').plus({ days: 20 }).toFormat('HH:mm dd-LLL-yyyy', { locale: 'en-US' });
    const due = history([['08:10 01-Mar-2026', 'Posting/Collection', 'SAMPLE OFFICE'], ['10:15 02-Mar-2026', 'Ready for dispatch', 'SAMPLE I.P.O'],
      [ahead, 'Expected arrival time to the port', '']]);
    expect(adapter({ fetcher: vi.fn<typeof fetch>(), trawl: null, browserExecutablePath: null, env: {}, recorder: NOOP_RECORDER }).plannedScans).toBe(true);
    expect(finishAdapterAnswer('korea-post', due, true).events?.map((event) => event.description)).toEqual(['Ready for dispatch', 'Posting/Collection']);
    // The inward office of exchange names the destination, whose clock its scan keeps: USJECS's is New York's.
    const landed = history([['08:10 01-Mar-2026', 'Posting/Collection', 'SAMPLE OFFICE'], ['10:15 02-Mar-2026', 'Ready for dispatch', 'SAMPLE I.P.O'],
      ['08:06 20-Apr-2026', 'Arrival at inward office of exchange', 'USJECS']]);
    expect(landed.destination_country).toBe('US');
    expect(dateLocalClocks('korea-post', landed).events?.[0]).toMatchObject({ time: '2026-04-20T08:06:00-04:00', time_zone: 'America/New_York' });
    expect(sailing.destination_country).toBeUndefined();
  });

  it("dates Canada Post's scans on Eastern time since October 2026, and on their own town's clock until then", () => {
    const toVancouver = (month: string) => history([['08:10 01-Mar-2026', 'Posting/Collection', 'SAMPLE OFFICE'], ['10:15 02-Mar-2026', 'Ready for dispatch', 'SAMPLE I.P.O'],
      [`11:20 02-${month}-2026`, 'Arrival at Destination Airport', 'VANCOUVER'], [`11:50 02-${month}-2026`, 'Delivered to Destination Post', 'VANCOUVER'],
      [`21:05 02-${month}-2026`, 'Arrival at inward office of exchange', 'CAYVRA'], [`07:45 03-${month}-2026`, 'Departure from inward office of exchange', 'CAYVRA'],
      [`06:25 05-${month}-2026`, 'Arrival at Office of Exchange', 'V9Z'], [`12:35 05-${month}-2026`, 'Unsuccessful delivery', 'V9Z'],
      [`19:15 06-${month}-2026`, 'Delivery complete', 'V9Z']]);
    const winter = toVancouver('Dec');
    expect(winter.destination_country).toBe('CA');
    expect(winter.last_update).toBe('2026-12-06T19:15:00-05:00');
    const clocks = (result: typeof winter) => dateLocalClocks('korea-post', result).events?.slice(0, 7).map((event) => `${event.time} ${event.time_zone}`);
    expect(clocks(winter)).toEqual([
      '2026-12-06T19:15:00-05:00 America/Toronto', '2026-12-05T12:35:00-05:00 America/Toronto', '2026-12-05T06:25:00-05:00 America/Toronto',
      '2026-12-03T07:45:00-05:00 America/Toronto', '2026-12-02T21:05:00-05:00 America/Toronto',
      // The airline's are the airport's.
      '2026-12-02T11:50:00-07:00 America/Vancouver', '2026-12-02T11:20:00-07:00 America/Vancouver']);
    expect(clocks(toVancouver('Aug'))).toEqual(['2026-08-06T19:15', '2026-08-05T12:35', '2026-08-05T06:25', '2026-08-03T07:45', '2026-08-02T21:05', '2026-08-02T11:50', '2026-08-02T11:20']
      .map((clock) => `${clock}:00-07:00 America/Vancouver`));
  });

  it('names the country the posting states until an inward office of exchange names it', () => {
    expect(posted('JAPAN')).toEqual({ destination_country: 'JP' });
    expect(posted('U.S.A')).toEqual({ destination_country: 'US' });
    expect(posted('CHINA(PEOPLES REP)')).toEqual({ destination_country: 'CN' });
    expect(posted('EXAMPLELAND')).toEqual({ destination_country_name: 'EXAMPLELAND' });
    expect(posted('JAPAN', 'CACEXX')).toEqual({ destination_country: 'CA' });
    // It stands on items that left Korea too.
    expect(posted('KOREA')).toEqual({});
  });

  it('does not confuse delivery to a destination operator with final delivery', () => {
    const $ = load(fixture());
    $('table').last().find('tbody tr').slice(2).remove();
    expect(parse($.html(), NUMBER)).toMatchObject({ status: 'in_transit', current_stage: 'in_transit', last_status_text: 'Delivered to Destination Post' });
  });

  it('deduplicates repeated scans and leaves new wording unmapped', () => {
    const $ = load(fixture());
    const history = $('table').last();
    history.find('tbody tr').last().find('td').eq(1).text('New carrier wording');
    history.find('tbody').append(history.find('tbody tr').last().clone());
    const result = parse($.html(), NUMBER);
    expect(result.status).toBe('unknown');
    expect(result.events?.[0]!.stage).toBeUndefined();
    expect(result.events).toHaveLength(5);
  });

  it('proves declared capabilities with synthetic history', () => {
    const result = parse(fixture(), NUMBER);
    const domestic = parse(fixture('domestic'), DOMESTIC);
    const checks: Record<string, boolean> = { history: Boolean(result.events?.length), location: Boolean(result.events?.some((event) => event.location)),
      delivered_at: domestic.delivered_at === '2026-09-30T01:08:00Z',
      destination_country: posted('JAPAN').destination_country === 'JP', courier_name: Boolean(domestic.courier_name),
      courier_phone: Boolean(domestic.courier_phone), service_name: Boolean(result.service_name && domestic.service_name) };
    const metadata = JSON.parse(readFileSync(new URL('./carrier.json', import.meta.url), 'utf8'));
    for (const capability of metadata.capabilities) expect(checks[capability], capability).toBe(true);
  });
});

describe('Korea Post domestic history', () => {
  it('reads the status label and office of each scan in Korean time, with the delivery’s wording', () => {
    const result = normalizeCarrierResult(parse(fixture('domestic'), DOMESTIC));
    const delivery = '배달완료(PRIVATE_DELIVERY_NOTE) (수령인:PRIVATE_RECEIVER - PRIVATE_RELATION)';
    expect(result).toMatchObject({ status: 'delivered', current_stage: 'delivered', last_status_text: delivery,
      last_update: '2026-09-30T01:08:00Z', delivered_at: '2026-09-30T01:08:00Z', receiver_name: 'PRIVATE_RECIPIENT', signed_by: 'PRIVATE_RECEIVER' });
    expect(result.events?.[0]).toMatchObject({ time: '2026-09-30T01:08:00Z', local_time: '2026-09-30T10:08:00', description: delivery, location: 'EXAMPLE DELIVERY' });
    expect(result.events?.map((event) => event.stage)).toEqual(['delivered', 'out_for_delivery', 'in_transit', 'in_transit', 'accepted', 'registered']);
    expect(result.events?.at(-1)).toMatchObject({ time: '2026-09-28T09:05:00Z', description: '운송장출력', location: 'EXAMPLE ORIGIN' });
    // The courier's name and phone stay in the scan's words too.
    expect(result.events?.[1]?.description).toBe('배달준비(집배원 홍길동 010-0000-0000)');
    expect(result).toMatchObject({ courier_name: '홍길동', courier_phone: '010-0000-0000', service_name: 'EXAMPLE_SERVICE' });
    expect(viewerText(result)).not.toMatch(/PRIVATE|홍길동|010-0000/);
    // The page can put a link to the courier's name there instead, and leave the service out.
    const link = parse(fixture('domestic').replace('(집배원 홍길동 010-0000-0000)', '(집배원정보 보기)').replace('EXAMPLE_SERVICE', ' '), DOMESTIC);
    expect(link).not.toHaveProperty('courier_name');
    expect(link).not.toHaveProperty('service_name');
    // The sender, the offices' phones and the acceptance photo stay out.
    const json = JSON.stringify(result);
    for (const excluded of ['PRIVATE_SENDER', 'PRIVATE_OFFICE_PHONE', 'PRIVATE_PHOTO']) expect(json).not.toContain(excluded);
  });

  it('keeps the latest scan in transit until delivery', () => {
    const $ = load(fixture('domestic'));
    $('table').last().find('tbody > tr').slice(-2).remove();
    const result = parse($.html(), DOMESTIC);
    expect(result).toMatchObject({ status: 'in_transit', current_stage: 'in_transit', last_status_text: '도착', receiver_name: 'PRIVATE_RECIPIENT' });
    expect(result.delivered_at).toBeUndefined();
    expect(result.signed_by).toBeUndefined();
  });

  it('only accepts the exact identity-bound missing-item notice', () => {
    expect(() => parse(fixture('domestic-not-found'), DOMESTIC)).toThrow(expect.objectContaining({ kind: 'not_found' }));
    expect(() => parse(fixture('domestic-not-found').replace('찾지 못했습니다', '조회할 수 없습니다'), DOMESTIC))
      .toThrow(expect.objectContaining({ kind: 'schema' }));
    expect(() => parse(fixture('domestic-not-found').replace(`>${DOMESTIC}<`, '>6000000000001<'), DOMESTIC))
      .toThrow('different or ambiguous');
    const $ = load(fixture('domestic-not-found'));
    $('table').first().find('tbody > tr').last().remove();
    expect(() => parse($.html(), DOMESTIC)).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
  });

  it('requires one basic-information table for the requested number', () => {
    expect(() => parse(fixture('domestic').replace(`>${DOMESTIC}<`, '>6000000000001<'), DOMESTIC)).toThrow('different or ambiguous');
    const $ = load(fixture('domestic'));
    $('body').append($('table').first().clone());
    expect(() => parse($.html(), DOMESTIC)).toThrow('different or ambiguous');
  });

  it.each(['date', 'header', 'label', 'cell'])('rejects an invalid %s rather than promoting an older scan', (mode) => {
    const $ = load(fixture('domestic'));
    const history = $('table').last();
    if (mode === 'date') history.find('tbody > tr').last().find('td').first().text('2026.02.30');
    if (mode === 'header') history.find('th').first().text('일자');
    if (mode === 'label') history.find('tbody > tr').last().find('span.evtnm').remove();
    if (mode === 'cell') history.find('tbody > tr').last().find('td').last().remove();
    expect(() => parse($.html(), DOMESTIC)).toThrow(expect.objectContaining({ kind: 'schema' }));
  });

  it.each([['인수완료', 'accepted'], ['집하완료', 'accepted'], ['운송장출력', 'registered'], ['배달준비', 'out_for_delivery']])('maps the domestic label %s', (wording, stage) => {
    const result = parse(fixture('domestic').replace('<span class="evtnm">배달완료</span>', `<span class="evtnm">${wording}</span>`), DOMESTIC);
    expect(result).toMatchObject({ current_stage: stage, last_status_text: expect.stringMatching(new RegExp(`^${wording}`)) as string });
    expect(result.delivered_at).toBeUndefined();
  });

  it('reads a failed domestic round, with the reason and the next one the page writes after it', () => {
    const cell = '<span class="evtnm">미배달</span> <br/> * 미배달 사유 : <a href="#">폐문부재</a> <br /><span class="tracered">(익일(영업일 기준)배달 예정)</span>';
    const result = parse(fixture('domestic').replace('<span class="evtnm">배달완료</span>', cell), DOMESTIC);
    expect(result).toMatchObject({ status: 'exception', current_stage: 'failed_attempt', last_status_text: expect.stringContaining('폐문부재') as string });
    expect(statusMap.stage(null, result.last_status_text!)).toBe('failed_attempt');
    expect(result.delivered_at).toBeUndefined();
  });

  it('leaves new wording unmapped', () => {
    const result = parse(fixture('domestic').replace('<span class="evtnm">배달완료</span>', '<span class="evtnm">새 처리현황</span>'), DOMESTIC);
    expect(result).toMatchObject({ status: 'unknown', last_status_text: expect.stringMatching(/^새 처리현황/) as string });
    expect(result.events?.[0]!.stage).toBeUndefined();
    expect(result.delivered_at).toBeUndefined();
  });
});

describe('Korea Post retrieval', () => {
  it('submits one fresh anonymous form with an HTML accept header', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(new Response(fixture()));
    const instance = adapter({ fetcher, trawl: null, browserExecutablePath: null, env: {}, recorder: NOOP_RECORDER });
    await expect(instance.track({ number: 'ee 000.000-005 kr' })).resolves.toMatchObject({ status: 'delivered' });
    const [url, init] = fetcher.mock.calls[0]!;
    expect(url).toBe('https://trace.epost.go.kr/xtts/servlet/kpl.tts.common.svl.SttSVL');
    expect(Object.fromEntries(new URLSearchParams(String(init?.body)))).toEqual({ target_command: 'kpl.tts.tt.epost.cmd.RetrieveEmsTraceEngCmd',
      JspURI: '/xtts/tt/epost/ems/EmsSearchResultEng.jsp', POST_CODE: NUMBER });
    expect(init).toMatchObject({ method: 'POST', cache: 'no-store', redirect: 'error' });
    expect(new Headers(init?.headers).get('Accept')).toContain('text/html');
    expect(new Headers(init?.headers).has('Cookie')).toBe(false);
    expect(init?.signal).toBeInstanceOf(AbortSignal);
  });

  it.each([[404, 'transport'], [410, 'transport'], [403, 'challenge'], [429, 'rate_limited']])('does not turn HTTP %s into shipment absence', async (status, kind) => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(new Response('failure', { status: Number(status) }));
    await expect(new KoreaPostTracker({ fetcher }).fetch(NUMBER)).rejects.toMatchObject({ kind });
    expect(fetcher).toHaveBeenCalledTimes(1);
  });

  it('reads a domestic number from the domestic page with one anonymous GET', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(new Response(fixture('domestic')));
    const instance = adapter({ fetcher, trawl: null, browserExecutablePath: null, env: {}, recorder: NOOP_RECORDER });
    await expect(instance.track({ number: '6000-0000-00000' })).resolves.toMatchObject({ status: 'delivered' });
    const [url, init] = fetcher.mock.calls[0]!;
    expect(url).toBe('https://service.epost.go.kr/trace.RetrieveDomRigiTraceList.comm?sid1=6000000000000&displayHeader=N');
    expect(init).toMatchObject({ method: 'GET', cache: 'no-store', redirect: 'error' });
    expect(init?.body).toBeUndefined();
    expect(new Headers(init?.headers).get('Accept')).toContain('text/html');
    expect(new Headers(init?.headers).has('Cookie')).toBe(false);
  });

  it('recognizes a domestic parcel its domestic page lists, and none it does not', async () => {
    const instance = (body: string, status = 200) => adapter({ fetcher: vi.fn<typeof fetch>().mockResolvedValue(new Response(body, { status })),
      trawl: null, browserExecutablePath: null, env: {}, recorder: NOOP_RECORDER });
    await expect(instance(fixture('domestic')).recognize!(DOMESTIC)).resolves.toMatchObject({ known: true });
    await expect(instance(fixture('domestic-not-found')).recognize!(DOMESTIC)).resolves.toEqual({ known: false });
    await expect(instance('failure', 429).recognize!(DOMESTIC)).rejects.toMatchObject({ kind: 'rate_limited' });
    const unused = vi.fn<typeof fetch>();
    await expect(adapter({ fetcher: unused, trawl: null, browserExecutablePath: null, env: {}, recorder: NOOP_RECORDER }).recognize!('600000000000'))
      .resolves.toEqual({ known: false });
    expect(unused).not.toHaveBeenCalled();
  });

  it('is asked about thirteen digits from 6 with the others in Korea and as a last resort elsewhere', () => {
    expect(recognitionAskedCarriers(DOMESTIC, { countryHint: 'KR' })).toContain('korea-post');
    expect(recognitionAskedCarriers(DOMESTIC, { countryHint: 'FR' })).not.toContain('korea-post');
    expect(recognitionCandidates(DOMESTIC, { countryHint: 'FR' }).find(({ carrier }) => carrier === 'korea-post')).toMatchObject({ lastResort: true });
    for (const other of ['1000000000000', '600000000000', '60000000000000']) {
      expect(recognitionCandidates(other, { countryHint: 'KR' }).map(({ carrier }) => carrier), other).not.toContain('korea-post');
    }
  });

  it('rejects other inputs before I/O, preserves cancellation and caps response size', async () => {
    const unused = vi.fn<typeof fetch>();
    await expect(new KoreaPostTracker({ fetcher: unused }).fetch('600000000000')).rejects.toMatchObject({ kind: 'invalid_input' });
    // The adapter refuses it before its lookup starts, so an ended signal does not hide it.
    await expect(adapter({ fetcher: unused, trawl: null, browserExecutablePath: null, env: {}, recorder: NOOP_RECORDER })
      .track({ number: '600000000000' }, { signal: AbortSignal.abort() })).rejects.toMatchObject({ kind: 'invalid_input' });
    await expect(new KoreaPostTracker({ fetcher: unused }).fetch(NUMBER, { signal: AbortSignal.abort() })).rejects.toThrow();
    expect(unused).not.toHaveBeenCalled();
    const huge = vi.fn<typeof fetch>().mockResolvedValue(new Response('x'.repeat(1_000_001)));
    await expect(new KoreaPostTracker({ fetcher: huge }).fetch(NUMBER)).rejects.toThrow('unexpectedly large');
  });
});
