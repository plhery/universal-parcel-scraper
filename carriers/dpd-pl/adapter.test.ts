import { readFileSync } from 'node:fs';
import { load } from 'cheerio';
import { describe, expect, it, vi } from 'vitest';
import { statusMapAnswer } from '../../app.js';
import { sameInstantIdentityPolicy } from '../../core/catalog/eventIdentity.js';
import { deliveryHandoff } from '../../core/catalog/handoff.js';
import { recognitionAskedCarriers } from '../../core/catalog/recognition.js';
import { dpdParcelNumber } from '../../core/detection/dpd.js';
import { detectCarrierMatch, isValidDpdParcelNumber, parseTrackingInput } from '../../core/detection/index.js';
import { InvalidInputError, NotFoundError } from '../../core/errors/index.js';
import { normalizeCarrierResult, type CarrierEvent, type CarrierResult } from '../../core/result/index.js';
import type { PickupHours } from '../../core/result/pickupHours.js';
import { fakeBudgetClock } from '../../testing/budgetClock.js';
import { placesForEvents } from '../../places/index.js';
import type { DpdAppService } from '../dpd-de/service.js';
import { DpdPlTracker, adapter, type DpdPlFranceLookup, type DpdPlOnwardLookup } from './adapter.js';
import { normalizeDpdPlNumber, parseDpdPl, validateDpdPlBootstrap } from './parser.js';
import { DPD_PL_POLISH, dpdPlScanStage, isDpdPlCollection, isDpdPlNotice } from './status.js';
import statuses from './statuses.json' with { type: 'json' };

const NUMBER = '9999000000001U';
const SECOND = '9999000000002U';
const html = readFileSync(new URL('./fixtures/history.html', import.meta.url), 'utf8');
const landing = '<form id="searchForm" action="./parcelDetails" class="form-block"><input type="text" name="p1" maxlength="28"/>'
  + '<input type="radio" name="typ" value="1" checked /><input type="radio" name="typ" value="2" /></form>';
const absent = (number = NUMBER) => `<div class="single-package"><fieldset class="compact"><p>There is no trace for this parcel (${number})</p>`
  + '<p>The reasons can be</p><ul><li><p>The number you have entered is incorrect</p></li></ul></fieldset></div>';
const absentInPolish = `<div class="single-package"><fieldset class="compact"><p>Wprowadzono błędny numer przesyłki (${NUMBER})</p><p>Powodem tego może być</p></fieldset></div>`;
const edit = (change: (document: ReturnType<typeof load>) => void) => { const $ = load(html, null, false); change($); return $.html(); };
const history = (...rows: [string, string, string, string][]) => edit($ => $('tbody').html(rows
  .map(([day, time, description, depot]) => `<tr><td>${day}</td><td>${time}</td><td>${description}</td><td>${depot}</td></tr>`).join('')));
// A page as the Polish session gives it: its heading, columns and labels in Polish.
const inPolish = (body: string) => { const $ = load(body, null, false);
  $('th').each((index, node) => { $(node).text(['Data', 'Godzina', 'Opis', 'Oddział'][index]!); });
  $('h3').text('Historia przesyłki');
  $('.form-group > .label').each((_, node) => { $(node).text(({ Parcel: 'Przesyłka', Package: 'Paczka' } as Record<string, string>)[$(node).text()] ?? $(node).text()); });
  return $.html(); };
const COOKIES = ['JSESSIONID=synthetic~session; Path=/; Secure; HttpOnly', '__cf_bm=synthetic.bot-score_1; HttpOnly; SameSite=None; Secure; Path=/'];
const page = (cookies = COOKIES, body = landing) => {
  const headers = new Headers({ 'Content-Type': 'text/html;charset=UTF-8' });
  for (const cookie of cookies) headers.append('Set-Cookie', cookie);
  return new Response(body, { headers });
};
const reply = (body = html, status = 200) => new Response(body, { status, headers: { 'Content-Type': 'text/html' } });
const environment = (fetcher: typeof fetch) => ({ fetcher, env: {}, trawl: null, browserExecutablePath: null, recorder: { step() {}, lookup() {} } });

describe('DPD Poland direct tracking', () => {
  it('projects the package history, with Polish clocks only where a Polish depot or pickup point scanned', () => {
    const result = normalizeCarrierResult(parseDpdPl(html, NUMBER));
    expect(result).toMatchObject({ status: 'delivered', current_stage: 'delivered', last_status_text: 'Parcel delivered',
      last_update: '2026-03-05T14:10:00+01:00', delivered_at: '2026-03-05T14:02:11+01:00' });
    expect(result.last_update_local).toBeUndefined();
    expect(result.events?.map(event => [event.description, event.stage, event.stage_source])).toEqual([
      ['Mail notification', 'delivered', 'none'],
      ['Parcel delivered', 'delivered', 'carrier_map'],
      ['SMS notification', 'ready_for_pickup', 'none'],
      ['Parcel collected by pickup point', 'ready_for_pickup', 'carrier_map'],
      ['Parcel dispatched to be collected by pickup point', 'in_transit', 'carrier_map'],
      ['Parcel received by DPD depot', 'in_transit', 'carrier_map'],
      ['Mail notification', 'accepted', 'none'],
      ['Parcel collected by courier', 'accepted', 'carrier_map'],
      ['Registered parcel data, parcel not dispatched yet', 'registered', 'carrier_map'],
    ]);
    expect(result.events?.[3]!.time).toBe('2026-03-04T09:25:41+01:00');
    expect(result.events?.[7]).toEqual({ local_time: '2026-03-03T18:47:30', provider_time_text: '2026-03-03 18:47:30',
      description: 'Parcel collected by courier', stage: 'accepted', stage_source: 'carrier_map' });
    expect(result.events?.every(event => event.location === undefined)).toBe(true);
    // The delivery's second line names who took the parcel, and the pickup point is the one the parcel was collected from.
    expect(result).toMatchObject({ signed_by: 'JANE EXAMPLE', pickup_point: 'Example Shop\nExample Street 1, 00-000 Example Town' });
    expect(JSON.stringify(result)).not.toMatch(/PL99001/);
  });

  it('tells when the point a parcel waits at is open, by the id of the link to it', async () => {
    const link = (id: string) => `Parcel collected by pickup point<br><a href="${id}" title="Example Street 1, 00-000 Example Town">Example Shop</a>`;
    const waiting = (href = 'http://dpck.pl/PL99001') => history(['2026-07-02', '09:10:00', link(href), 'ZZ1/PL99001'],
      ['2026-07-02', '08:00:00', 'Parcel dispatched to be collected by pickup point', 'ZZ1'], ['2026-07-01', '09:00:00', 'Parcel collected by courier', 'ZZ1']);
    const hours = { time_zone: 'Europe/Warsaw', read_at: '2026-07-02T10:00:00.000Z', week: [[['06:00', '23:00']], [], null, null, null, null, []] } as PickupHours;
    const track = (body: string, parcelShop: DpdAppService['parcelShop'], times = 1) => {
      const fetcher = vi.fn<typeof fetch>(async (_, init) => (init?.method === 'POST' ? reply(body) : page()));
      const tracker = new DpdPlTracker({ fetcher, shops: { parcelShop } });
      return Array.from({ length: times }).reduce<Promise<CarrierResult>>(async (last) => { await last; return tracker.fetch(NUMBER); }, Promise.resolve({}) as Promise<never>);
    };
    const shop = vi.fn<DpdAppService['parcelShop']>(async () => ({ name: 'Example Shop', address: 'Example Street 1\n00000 Example Town', hours }));
    expect(await track(waiting(), shop, 2)).toMatchObject({ current_stage: 'ready_for_pickup', pickup_point: 'Example Shop\nExample Street 1, 00-000 Example Town', pickup_hours: hours });
    expect(shop.mock.calls.map(([id]) => id)).toEqual(['PL99001']);
    // Two points of one text: the parcel waits at the newest one.
    const moved = history(['2026-07-02', '09:10:00', link('http://dpck.pl/PL99002'), 'ZZ1/PL99002'], ['2026-07-01', '09:10:00', link('http://dpck.pl/PL99001'), 'ZZ1/PL99001'],
      ['2026-07-01', '08:00:00', 'Parcel collected by courier', 'ZZ1']);
    shop.mockClear();
    expect(await track(moved, shop)).toHaveProperty('pickup_hours');
    expect(shop.mock.calls.map(([id]) => id)).toEqual(['PL99002']);
    // A service that fails, does not answer in time or has no hours leaves the history.
    for (const parcelShop of [async () => { throw new TypeError('synthetic failure'); }, async () => undefined, async () => ({ name: '', address: 'Example Street 1' })]) {
      const result = await track(waiting(), parcelShop);
      expect(result).toMatchObject({ current_stage: 'ready_for_pickup', pickup_point: 'Example Shop\nExample Street 1, 00-000 Example Town' });
      expect(result).not.toHaveProperty('pickup_hours');
    }
    // A link elsewhere names no point, and a parcel collected or on its way asks nothing.
    shop.mockClear();
    for (const body of [waiting('http://example.test/PL99001'), html, history(['2026-07-01', '09:00:00', 'Parcel collected by courier', 'ZZ1'])]) {
      expect(await track(body, shop)).not.toHaveProperty('pickup_hours');
    }
    expect(shop).not.toHaveBeenCalled();
  });

  it('names the packages of a parcel of several, whichever was asked, and none for a parcel of one', () => {
    const shipment = { shipment_number: NUMBER, piece_numbers: [NUMBER, SECOND] };
    const second = edit($ => { $('input.js-waybill-paczki').attr('value', SECOND); $('.input-text').eq(1).text(SECOND); });
    expect(normalizeCarrierResult(parseDpdPl(html, NUMBER))).toMatchObject(shipment);
    expect(normalizeCarrierResult(parseDpdPl(second, SECOND))).toMatchObject(shipment);
    for (const body of [edit($ => $(`option[value="${SECOND}"]`).remove()), edit($ => $('select[name="parcel"]').remove()),
      edit($ => $(`option[value="${SECOND}"]`).attr('value', 'all'))]) {
      expect(parseDpdPl(body, NUMBER)).not.toHaveProperty('piece_numbers');
      expect(parseDpdPl(body, NUMBER)).not.toHaveProperty('shipment_number');
    }
  });

  it('binds the reply to the requested package, including a second package of the parcel', () => {
    const second = edit($ => { $('input.js-waybill-paczki').attr('value', SECOND); $('.input-text').eq(1).text(SECOND); });
    expect(parseDpdPl(second, SECOND).status).toBe('delivered');
    for (const body of [second, edit($ => $('input.js-waybill-paczki').attr('value', SECOND)), edit($ => $('.input-text').eq(1).text(SECOND)),
      edit($ => $('input.js-waybill-paczki').clone().appendTo('.single-package')), edit($ => $('input.js-waybill').remove()),
      edit($ => $(`option[value="${NUMBER}"]`).remove()), edit($ => $('table.table-track').clone().appendTo('.single-package'))]) {
      expect(() => parseDpdPl(body, NUMBER)).toThrowError(expect.objectContaining({ kind: 'schema' }));
    }
  });

  it('reads the package number before the state a delivery round shows beside it', () => {
    const shown = (value: string) => edit($ => $('.input-text').eq(1).html(`${value}&nbsp;\n               Currently being delivered`));
    expect(parseDpdPl(shown(NUMBER), NUMBER).status).toBe('delivered');
    for (const value of [SECOND, `${NUMBER}0`, `X${NUMBER}`]) {
      expect(() => parseDpdPl(shown(value), NUMBER)).toThrowError(expect.objectContaining({ kind: 'schema' }));
    }
  });

  it('takes a waybill or a DPD parcel number, without its check character', () => {
    const check = [...'0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ'].find(character => isValidDpdParcelNumber(`13000000000002${character}`))!;
    const wrong = check === 'A' ? 'B' : 'A';
    expect(normalizeDpdPlNumber(' 9999 0000 0000 1u ')).toBe(NUMBER);
    expect(normalizeDpdPlNumber('13000000000002')).toBe('13000000000002');
    expect(normalizeDpdPlNumber(`13000000000002${check}`)).toBe('13000000000002');
    for (const number of ['', '999900000001U', '99990000000001UU', '1300000000000', `13000000000002${wrong}`, 'ABCDEFGHIJKLMN']) {
      expect(() => normalizeDpdPlNumber(number)).toThrow(InvalidInputError);
    }
  });

  it('selects its waybill, lists its fourteen-digit range first, and reads its links whatever search type they name', () => {
    expect(detectCarrierMatch(NUMBER)).toMatchObject({ carrier: 'dpd-pl', confidence: 'high' });
    const shared = detectCarrierMatch('13000000000002');
    expect(shared).toMatchObject({ carrier: 'unknown', confidence: 'low', preferred: ['dpd-pl'] });
    expect(shared.candidates[0]).toBe('dpd-pl');
    expect(parseTrackingInput(`https://tracktrace.dpd.com.pl/parcelDetails?typ=1&p1=${NUMBER}`))
      .toMatchObject({ trackingNumber: NUMBER, carrier: 'dpd-pl', confidence: 'high', source: 'link' });
    expect(parseTrackingInput('https://tt.dpd.com.pl/EN/parcelDetails?p1=13000000000002&typ=3'))
      .toMatchObject({ trackingNumber: '13000000000002', carrier: 'dpd-pl', confidence: 'high', source: 'link' });
  });

  it('lists its range first for a parcel number typed with its check character, and only when the character matches', () => {
    const checked = (digits: string) => `${digits}${[...'0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ'].find(character => dpdParcelNumber(`${digits}${character}`))!}`;
    for (const number of [checked('13000000000002'), checked('13000000000038')]) {
      const match = detectCarrierMatch(number);
      expect(match).toMatchObject({ carrier: 'unknown', confidence: 'low', preferred: ['dpd-pl'] });
      expect(match.candidates[0]).toBe('dpd-pl');
      expect(match.candidates).toEqual(expect.arrayContaining(['dpd', 'dpd-de', 'dpd-uk', 'chronopost']));
      expect(recognitionAskedCarriers(number)[0]).toBe('dpd-pl');
    }
    // The second check character is a digit, so fifteen-digit rules of other carriers match too.
    expect(detectCarrierMatch(checked('13000000000038')).candidates).toEqual(expect.arrayContaining(['dpd-fr', 'brt', 'yunda']));
    const valid = checked('13000000000002');
    const wrong = `${valid.slice(0, 14)}${valid.endsWith('A') ? 'B' : 'A'}`;
    expect(detectCarrierMatch(wrong).candidates).not.toContain('dpd-pl');
    expect(detectCarrierMatch(checked('14000000000002'))).not.toMatchObject({ preferred: ['dpd-pl'] });
    expect(detectCarrierMatch(checked('14000000000002')).candidates).not.toContain('dpd-pl');
  });

  it('asks about fourteen digits outside its range for a lookup in Poland, and elsewhere only once the others have missed', () => {
    const other = '05000000000001';
    expect(detectCarrierMatch(other)).toMatchObject({ carrier: 'unknown', confidence: 'low', candidates: expect.arrayContaining(['dpd-pl']) });
    expect(detectCarrierMatch(other).preferred).not.toContain('dpd-pl');
    expect(recognitionAskedCarriers(other, { countryHint: 'PL' })).toContain('dpd-pl');
    for (const countryHint of ['DE', 'FR']) expect(recognitionAskedCarriers(other, { countryHint })).not.toContain('dpd-pl');
    expect(recognitionAskedCarriers('13000000000002', { countryHint: 'FR' })[0]).toBe('dpd-pl');
  });

  it('reports a parcel absent only on the scoped no-trace answer naming the number', () => {
    expect(() => parseDpdPl(absent(), NUMBER)).toThrowError(expect.objectContaining({ kind: 'not_found' }));
    expect(() => parseDpdPl(absentInPolish, NUMBER)).toThrowError(expect.objectContaining({ kind: 'not_found' }));
    expect(() => parseDpdPl(absent(SECOND), NUMBER)).toThrowError(expect.objectContaining({ kind: 'schema' }));
    for (const body of ['<html>Maintenance</html>', absent().replace('There is no trace', 'There is a problem'),
      absent().replace('</fieldset>', '</fieldset><fieldset class="compact"><p>Notice</p></fieldset>'), edit($ => $('table').remove())]) {
      expect(() => parseDpdPl(body, NUMBER)).toThrowError(expect.objectContaining({ kind: 'indeterminate' }));
    }
    expect(() => parseDpdPl('<html><head><title>Just a moment...</title></head></html>', NUMBER)).toThrowError(expect.objectContaining({ kind: 'challenge' }));
  });

  it('keeps wording it does not know and leaves out a row without any', () => {
    const result = parseDpdPl(history(['2026-03-05', '15:00:00', '2nd attempt / "Example" &amp; more!', 'ZZZ'],
      ['2026-03-05', '14:30:00', '', 'ZZZ'], ['2026-03-05', '14:02:11', 'Parcel delivered', 'ZZZ']), NUMBER);
    expect(result.events?.map(event => [event.description, event.stage])).toEqual([
      ['2nd attempt / "Example" & more!', undefined], ['Parcel delivered', 'delivered'],
    ]);
    expect(() => parseDpdPl(history(['2026-03-05', '14:30:00', '', 'ZZZ']), NUMBER)).toThrowError(expect.objectContaining({ kind: 'indeterminate' }));
  });

  it('rejects mixed languages, changed columns and malformed rows, and bounds the history', () => {
    for (const body of [edit($ => $('th').first().text('Data')), edit($ => $('h3').text('Historia przesyłki')),
      inPolish(history(['2026-03-05', '14:02:11', 'Przesyłka doręczona', 'ZZZ'])).replace('>Paczka<', '>Package<'),
      history(['2026-03-05', '14:02:11', 'Parcel delivered', 'ZZZ']).replace('<td>ZZZ</td>', '<td>ZZZ</td><td>Extra</td>'),
      history(['05.03.2026', '14:02:11', 'Parcel delivered', 'ZZZ']), history(['2026-03-05', '14:02', 'Parcel delivered', 'ZZZ']),
      history(['2026-02-30', '14:02:11', 'Parcel delivered', 'ZZZ']),
      history(...Array.from({ length: 501 }, () => ['2026-03-05', '14:02:11', 'Parcel received by DPD depot', 'ZZZ'] as [string, string, string, string]))]) {
      expect(() => parseDpdPl(body, NUMBER)).toThrowError(expect.objectContaining({ kind: 'schema' }));
    }
    expect(() => parseDpdPl(history(), NUMBER)).toThrowError(expect.objectContaining({ kind: 'indeterminate' }));
    expect(() => parseDpdPl(history(['2026-03-05', '14:02:11', 'Mail notification', 'XX1']), NUMBER)).toThrowError(expect.objectContaining({ kind: 'indeterminate' }));
    const long = history(...Array.from({ length: 120 }, (_, index) => ['2026-03-05', `14:${String(index % 60).padStart(2, '0')}:${String(Math.floor(index / 60)).padStart(2, '0')}`,
      'Parcel received by DPD depot', 'ZZZ'] as [string, string, string, string]));
    expect(parseDpdPl(long, NUMBER).events).toHaveLength(100);
  });

  it('stages a collection by the scans before it', () => {
    const droppedOff = parseDpdPl(history(['2026-07-02', '08:00:00', 'Parcel received by DPD depot', 'ZZ1'],
      ['2026-07-01', '18:00:00', 'Parcel collected by courier', 'ZZ1'], ['2026-07-01', '12:00:00', 'Mail notification', 'XX1'],
      ['2026-07-01', '11:00:00', 'Parcel dropped-off in pickup point', 'ZZ1/PL99001'],
      ['2026-06-30', '10:00:00', 'Registered parcel data, parcel not dispatched yet', '']), NUMBER);
    expect(droppedOff.events?.map(event => event.stage)).toEqual(['in_transit', 'in_transit', 'accepted', 'accepted', 'registered']);
    expect(droppedOff.events?.[0]!.time).toBe('2026-07-02T08:00:00+02:00');
    const inbound = parseDpdPl(history(['2026-07-03', '09:00:00', 'Parcel received by DPD depot', 'ZZZ'],
      ['2026-07-02', '21:00:00', 'Parcel collected by courier', ''], ['2026-07-02', '08:00:00', 'Parcel received by DPD depot', ''],
      ['2026-07-01', '17:00:00', 'Parcel collected', ''], ['2026-07-01', '09:00:00', 'Registered parcel data, parcel not dispatched yet', '']), NUMBER);
    expect(inbound.events?.map(event => [event.stage, event.time ?? event.local_time])).toEqual([['in_transit', '2026-07-03T09:00:00+02:00'],
      ['in_transit', '2026-07-02T21:00:00'], ['in_transit', '2026-07-02T08:00:00'], ['accepted', '2026-07-01T17:00:00'], ['registered', '2026-07-01T09:00:00']]);
    const noticeFirst = parseDpdPl(history(['2026-07-02', '09:00:00', 'Parcel received by DPD depot', 'ZZZ'], ['2026-07-01', '09:00:00', 'SMS notification', 'XX1']), NUMBER);
    expect(noticeFirst.events?.map(event => [event.stage, event.stage_source])).toEqual([['in_transit', 'carrier_map'], ['registered', 'none']]);
  });

  it("places a depot's scans and its round in its town, when its code is known", () => {
    const { events } = parseDpdPl(history(['2026-07-04', '12:00:00', 'Parcel delivered', 'WRO'], ['2026-07-04', '07:00:00', 'Parcel dispatched to be delivered', 'WRO'],
      ['2026-07-03', '10:00:00', 'Parcel collected by pickup point', 'WRO/PL99001'],
      ['2026-07-03', '08:00:00', 'Parcel received by DPD depot', 'WRO'], ['2026-07-03', '07:00:00', 'Mail notification', 'WA1'],
      ['2026-07-02', '23:00:00', 'Parcel received by DPD depot', 'NCS'], ['2026-07-02', '21:00:00', 'Parcel received by DPD depot', 'ZZ1'],
      ['2026-07-02', '20:00:00', 'Parcel received by DPD depot', 'WRS'], ['2026-07-02', '16:00:00', 'Parcel collected by courier', 'WA1'],
      ['2026-07-02', '09:00:00', 'Registered parcel data, parcel not dispatched yet', '']), NUMBER);
    // The door and a pickup point can be in another town than the depot, and notices come from the head office.
    expect(events?.map((event) => event.location)).toEqual([undefined, 'Wrocław, PL', undefined, 'Wrocław, PL', undefined, 'Dobra, PL', undefined, 'Parzniew, PL', undefined, undefined]);
    expect(placesForEvents((events ?? []).map((event) => event.location), { carriers: ['dpd-pl'] }).flatMap((place) => place?.name ?? [])).toEqual(['Wrocław', 'Wrocław', 'Dobra', 'Parzniew']);
  });

  it("reads a pickup point's intake between two depot scans as a passage, not a wait", () => {
    const start = [['2026-07-02', '09:00:00', 'Parcel received by DPD depot', 'ZZ1'],
      ['2026-07-01', '09:00:00', 'Parcel collected by courier', 'ZZ1']] as [string, string, string, string][];
    const intake: [string, string, string, string] = ['2026-07-02', '09:10:00', 'Parcel collected by pickup point', 'ZZ1/PL99001'];
    const stages = (...rows: [string, string, string, string][]) => parseDpdPl(history(...rows, ...start), NUMBER).events?.map(event => event.stage);
    const notice: [string, string, string, string] = ['2026-07-02', '09:12:00', 'Mail notification', 'XX1'];
    expect(stages(['2026-07-02', '09:15:00', 'Parcel received by DPD depot', 'ZZ1'], notice, intake))
      .toEqual(['in_transit', 'in_transit', 'in_transit', 'in_transit', 'accepted']);
    // The newest scan, or one a dispatch, the end of a wait or a delivery stands beside, is the wait for the recipient.
    expect(stages(intake)).toEqual(['ready_for_pickup', 'in_transit', 'accepted']);
    expect(stages(['2026-07-03', '09:15:00', 'Parcel received by DPD depot', 'ZZ1'], intake, ['2026-07-02', '09:05:00', 'Parcel dispatched to be collected by pickup point', 'ZZ1']))
      .toEqual(['in_transit', 'ready_for_pickup', 'in_transit', 'in_transit', 'accepted']);
    expect(stages(['2026-07-09', '09:15:00', 'Waiting for pickup timeout', 'ZZ1'], intake)?.[1]).toBe('ready_for_pickup');
    expect(stages(['2026-07-03', '09:15:00', 'Parcel delivered', 'ZZ1'], intake)).toEqual(['delivered', 'ready_for_pickup', 'in_transit', 'accepted']);
  });

  it('keeps a collection order passed to the courier before the collection', () => {
    const ordered = [['2026-07-02', '07:19:17', 'Collection request dispatched to Courier', ''],
      ['2026-07-01', '14:04:16', 'Registered parcel data, parcel not dispatched yet', ''],
      ['2026-07-01', '14:04:15', 'Collection request created', '']] as [string, string, string, string][];
    const waiting = parseDpdPl(history(...ordered), NUMBER);
    expect(waiting).toMatchObject({ current_stage: 'registered', last_status_text: 'Collection request dispatched to Courier' });
    expect(waiting.events?.map(event => [event.stage, event.stage_source])).toEqual([['registered', 'carrier_map'],
      ['registered', 'carrier_map'], ['registered', 'carrier_map']]);
    const collected = parseDpdPl(history(['2026-07-02', '15:00:00', 'Parcel collected by courier', 'ZZ1'], ...ordered), NUMBER);
    expect(collected.events?.map(event => event.stage)).toEqual(['accepted', 'registered', 'registered', 'registered']);
  });

  it('ends delivery at a refusal, and the history at a return, without keeping the return number', () => {
    const result = parseDpdPl(history(['2026-07-04', '10:00:00', 'Parcel return<br>Return parcel number:&nbsp;<a href="./parcelDetails?p1=9999000000003L">9999000000003L</a>', 'ZZ1'],
      ['2026-07-03', '10:00:00', 'Parcel not delivered - recipient resigned', ''], ['2026-07-02', '10:00:00', 'Parcel collected by courier', ''],
      ['2026-07-01', '10:00:00', 'Registered parcel data, parcel not dispatched yet', '']), NUMBER);
    expect(result).toMatchObject({ status: 'exception', current_stage: 'returned', last_status_text: 'Parcel return' });
    expect(result.events?.map(event => event.stage)).toEqual(['returned', 'exception', 'accepted', 'registered']);
    expect(JSON.stringify(result)).not.toContain('9999000000003L');
    // The return itself can still be scanned under the first number, as the way back.
    const back = parseDpdPl(history(['2026-07-05', '02:00:00', 'Sent outside Poland', 'ZZ2'], ['2026-07-04', '10:00:00', 'Parcel return', 'ZZ1'],
      ['2026-07-02', '10:00:00', 'Parcel collected by courier', '']), NUMBER);
    expect(back.events?.map(event => event.stage)).toEqual(['exception', 'returned', 'accepted']);
    // The Polish page's return reads alike, on the page and in a provider's copy.
    const polish = parseDpdPl(history(['2026-07-04', '10:00:00', 'Zwrot przesyłki', 'ZZ1'], ['2026-07-02', '10:00:00', 'Parcel collected by courier', '']), NUMBER);
    expect(polish).toMatchObject({ status: 'exception', current_stage: 'returned', last_status_text: 'Zwrot przesyłki' });
    for (const wording of ['Parcel return', 'Zwrot przesyłki']) {
      expect(statusMapAnswer({ carrier: 'dpd-pl', providerCode: null, description: wording }), wording).toEqual({ kind: 'mapped', stage: 'returned' });
    }
    // A refusal worded as such stops delivery too, where the shared wording rules would read a missed delivery.
    const refused = parseDpdPl(history(['2026-07-03', '10:00:00', 'Parcel not delivered - refusal', ''],
      ['2026-07-02', '10:00:00', 'Parcel collected by courier', '']), NUMBER);
    expect(refused).toMatchObject({ status: 'exception', current_stage: 'exception', last_status_text: 'Parcel not delivered - refusal' });
    expect(statusMapAnswer({ carrier: 'dpd-pl', providerCode: null, description: 'Parcel not delivered - refusal' }))
      .toEqual({ kind: 'mapped', stage: 'exception' });
  });

  it('reads the moves after a return started as the way back, and a parcel sent abroad coming back under a new number as returned', () => {
    const abroad: [string, string, string, string][] = [['2026-07-04', '10:00:00', 'Redirection to other depot', 'ZZ1'],
      ['2026-07-04', '09:59:00', 'Return to the sender', 'ZZ1'], ['2026-07-03', '10:00:00', 'Sent outside Poland', 'ZZ1'],
      ['2026-07-02', '10:00:00', 'Parcel collected by courier', ''], ['2026-07-01', '10:00:00', 'Registered parcel data, parcel not dispatched yet', '']];
    const result = parseDpdPl(history(['2026-07-06', '10:00:00', 'Parcel delivered', 'ZZ1'], ...abroad), NUMBER);
    expect(result).toMatchObject({ status: 'exception', current_stage: 'returned', last_status_text: 'Parcel delivered' });
    expect(result.events?.map(event => event.stage)).toEqual(['returned', 'exception', 'exception', 'in_transit', 'accepted', 'registered']);
    // The export's return goes back under a new parcel number, which is not kept: the original parcel's history ends there.
    const back = parseDpdPl(history(['2026-07-05', '10:00:00', 'Return of an export shipment<br>Return parcel number:&nbsp;<a href="./parcelDetails?p1=9999000000003L">9999000000003L</a>', 'ZZ1'],
      ...abroad), NUMBER);
    expect(back).toMatchObject({ status: 'exception', current_stage: 'returned', last_status_text: 'Return of an export shipment' });
    expect(back.events?.map(event => event.stage)).toEqual(['returned', 'exception', 'exception', 'in_transit', 'accepted', 'registered']);
    expect(JSON.stringify(back)).not.toContain('9999000000003L');
    // Without a return to the sender before it, and on the Polish page, where the depot abroad is told apart.
    const polish = parseDpdPl(history(['2026-07-05', '10:00:00', 'Zwrot przesyłki exportowej<br>Numer paczki zwrotnej:&nbsp;9999000000003L', 'ZZ1'],
      ['2026-07-04', '10:00:00', 'Przyjęcie przesyłki w oddziale DPD', 'ZZ1'], ['2026-07-03', '10:00:00', 'Przesłanie od innego oddziału za granicą', ''],
      ['2026-07-02', '10:00:00', 'Przeładunek w sortowni za granicą', '']), NUMBER);
    expect(polish).toMatchObject({ status: 'exception', current_stage: 'returned', last_status_text: 'Zwrot przesyłki exportowej' });
    expect(polish.events?.map(event => event.stage)).toEqual(['returned', 'in_transit', 'in_transit', 'in_transit']);
    for (const wording of ['Return of an export shipment', 'Zwrot przesyłki exportowej']) {
      expect(statusMapAnswer({ carrier: 'dpd-pl', providerCode: null, description: wording }), wording).toEqual({ kind: 'mapped', stage: 'returned' });
    }
  });

  it("keeps a parcel delivered when the pickup point's intake or the end of its wait is logged after the delivery", () => {
    const delivered: [string, string, string, string][] = [['2026-07-03', '13:22:32', 'Parcel delivered<br>Recipient:&nbsp;J......E', 'ZZ1'],
      ['2026-07-03', '07:31:00', 'Parcel dispatched to be collected by pickup point', 'ZZ1'], ['2026-07-02', '16:06:39', 'Parcel collected by courier', '']];
    for (const late of ['Parcel collected by pickup point', 'Waiting for pickup timeout']) {
      const result = parseDpdPl(history(['2026-07-03', '13:23:14', late, ''], ...delivered), NUMBER);
      expect(result, late).toMatchObject({ status: 'delivered', current_stage: 'delivered', last_status_text: 'Parcel delivered',
        delivered_at: '2026-07-03T13:22:32+02:00', signed_by: 'J......E' });
      expect(result.events?.[0]).toMatchObject({ description: late, stage: 'delivered', stage_source: 'none' });
    }
    // The point's count of the parcel it keeps, on the mornings after its intake.
    expect(parseDpdPl(history(['2026-07-05', '06:54:41', 'Parcel stored in pickup point', ''], ['2026-07-04', '17:33:53', 'Parcel collected by pickup point', '']), NUMBER))
      .toMatchObject({ status: 'out_for_delivery', current_stage: 'ready_for_pickup' });
    // A point the scan names holds the parcel, and one never delivered waits or has waited.
    expect(parseDpdPl(history(['2026-07-04', '10:00:00', 'Parcel collected by pickup point<br>Pickup Point: <a href="#" title="Example Street 1">Example Shop</a>', '/PL99001'],
      ...delivered), NUMBER)).toMatchObject({ current_stage: 'ready_for_pickup', pickup_point: 'Example Shop\nExample Street 1' });
    expect(parseDpdPl(history(['2026-07-08', '00:31:05', 'Waiting for pickup timeout', ''], ['2026-07-03', '13:23:14', 'Parcel collected by pickup point', '']), NUMBER))
      .toMatchObject({ current_stage: 'exception' });
  });

  it('keeps the point its intake links to while later scans count the parcel there or ask for its collection', () => {
    const intake = (day: string, name: string): [string, string, string, string] => [day, '16:33:34',
      `Parcel collected by pickup point<br>Pickup Point: <a href="#" title="Example Street 1, Example Town">${name}</a>`, 'ZZ1/PL99001'];
    const later: [string, string, string, string][] = [['2026-07-04', '09:00:00', 'To be collected personally', 'ZZ1/PL99001'],
      ['2026-07-04', '06:54:41', 'Parcel stored in pickup point', '']];
    const point = 'Example Shop\nExample Street 1, Example Town';
    expect(parseDpdPl(history(...later, intake('2026-07-03', 'Example Shop')), NUMBER)).toMatchObject({ current_stage: 'ready_for_pickup', pickup_point: point });
    expect(parseDpdPl(history(['2026-07-05', '12:00:00', 'Parcel delivered', 'ZZ1/PL99001'], ...later, intake('2026-07-03', 'Example Shop')), NUMBER))
      .toMatchObject({ current_stage: 'delivered', pickup_point: point });
    // The point of an earlier wait is not the one the parcel waits at now, and an intake can name none.
    const moved: [string, string, string, string] = ['2026-07-03', '18:00:00', 'Parcel dispatched to be collected by pickup point', 'ZZ1'];
    expect(parseDpdPl(history(...later, moved, intake('2026-07-03', 'Example Shop')), NUMBER)).not.toHaveProperty('pickup_point');
    expect(parseDpdPl(history(['2026-07-03', '13:23:14', 'Parcel collected by pickup point', '']), NUMBER)).not.toHaveProperty('pickup_point');
    // Delivered on a round after it left the point.
    expect(parseDpdPl(history(['2026-07-06', '14:00:00', 'Parcel delivered', 'ZZ1'], ['2026-07-06', '08:00:00', 'Parcel dispatched to be delivered', 'ZZ1'],
      ['2026-07-05', '18:00:00', 'Parcel received by DPD depot', 'ZZ1'], intake('2026-07-03', 'Example Shop')), NUMBER)).not.toHaveProperty('pickup_point');
  });

  it("gives the destination and the number a parcel sent abroad goes on under, and names the DPD network that delivers there", () => {
    const renamed = (country: string, number: string): [string, string, string, string] => ['2026-07-04', '06:26:32',
      `Sent outside Poland with new tracking number<br>Destination country:&nbsp;${country}<br>New parcel number:&nbsp;${number}`, 'ZZ2'];
    const collected: [string, string, string, string] = ['2026-07-02', '16:06:39', 'Parcel collected by courier', ''];
    for (const [country, carrier] of [['BG', 'speedy'], ['GR', 'dpd-gr']] as const) {
      const result = normalizeCarrierResult(parseDpdPl(history(['2026-07-06', '09:00:00', 'Parcel received by DPD depot', ''], renamed(country, '60000000001'), collected), NUMBER));
      expect(result).toMatchObject({ current_stage: 'in_transit', destination_country: country, delivery_tracking_number: '60000000001', delivery_carrier: carrier });
      expect(deliveryHandoff('dpd-pl', NUMBER, result)).toEqual({ carrier, number: '60000000001', basis: 'partner' });
      expect(result.events?.[1]?.description).toBe('Sent outside Poland with new tracking number');
    }
    // Another country, or a number that is not the network's waybill, is given without a carrier.
    for (const [country, number] of [['LT', '60000000001'], ['BG', '60000000001002']] as const) {
      const result = parseDpdPl(history(renamed(country, number), collected), NUMBER);
      expect(result).toMatchObject({ destination_country: country, delivery_tracking_number: number });
      expect(result).not.toHaveProperty('delivery_carrier');
    }
    // Once delivered, no other tracker is needed.
    const delivered = parseDpdPl(history(['2026-07-08', '09:00:00', 'Parcel delivered', ''], renamed('BG', '60000000001'), collected), NUMBER);
    expect(delivered).toMatchObject({ current_stage: 'delivered', destination_country: 'BG', delivery_tracking_number: '60000000001' });
    expect(delivered).not.toHaveProperty('delivery_carrier');
  });

  it('keeps new wording unstaged and never derives an older delivery or a foreign clock', () => {
    const unknown = parseDpdPl(history(['2026-07-03', '09:00:00', 'Parcel teleported<br>Recipient: JANE EXAMPLE', 'ZZZ'],
      ['2026-07-03', '08:00:00', 'Recipient: JANE EXAMPLE', 'ZZZ'], ['2026-07-02', '09:00:00', 'Parcel delivered', 'ZZZ']), NUMBER);
    expect(unknown).toMatchObject({ status: 'unknown', last_status_text: 'Parcel teleported' });
    expect(unknown.current_stage).toBeUndefined();
    expect(unknown.delivered_at).toBeUndefined();
    expect(unknown.events?.slice(0, 2).map(event => [event.description, event.stage])).toEqual([['Parcel teleported', undefined], ['Recipient: JANE EXAMPLE', undefined]]);
    // Only the delivery's line says who took the parcel.
    expect(unknown.signed_by).toBeUndefined();
    for (const depot of ['', '0176', 'zz1', 'ZZZ/XX99001']) {
      const abroad = parseDpdPl(history(['2026-07-02', '09:00:00', 'Parcel delivered', depot]), NUMBER);
      expect(abroad).toMatchObject({ status: 'delivered', last_update: null, last_update_local: '2026-07-02T09:00:00' });
      expect(abroad.delivered_at).toBeUndefined();
      expect(abroad.events?.[0]).toMatchObject({ local_time: '2026-07-02T09:00:00', provider_time_text: '2026-07-02 09:00:00' });
    }
    expect(parseDpdPl(history(['2026-07-02', '09:00:00', 'Parcel delivered', '/PL99001']), NUMBER).delivered_at).toBe('2026-07-02T09:00:00+02:00');
  });

  it('maps every recorded wording, and the status map answers as the parser stages', () => {
    for (const entry of statuses.entries) {
      if ('stage' in entry && entry.stage) {
        expect(dpdPlScanStage(entry.wording), entry.wording).toBe(entry.stage);
        expect(statusMapAnswer({ carrier: 'dpd-pl', description: entry.wording })).toEqual({ kind: 'mapped', stage: entry.stage });
      } else {
        expect(isDpdPlNotice(entry.wording) || isDpdPlCollection(entry.wording), entry.wording).toBe(true);
      }
    }
    expect(statusMapAnswer({ carrier: 'dpd-pl', description: ' sms   Notification ' })).toMatchObject({ kind: 'intentional_gap' });
    expect(statusMapAnswer({ carrier: 'dpd-pl', description: 'Later delivery date agreed' }))
      .toEqual({ kind: 'intentional_gap', note: expect.stringMatching(/keeps the stage/) });
    expect(statusMapAnswer({ carrier: 'dpd-pl', description: 'Parcel collected by courier' })).toEqual({ kind: 'unknown' });
    expect(statusMapAnswer({ carrier: 'dpd-pl', providerCode: 'DLV', description: 'Parcel delivered' })).toEqual({ kind: 'unknown' });
    for (const wording of ['constructor', 'toString', 'Delivered']) expect(dpdPlScanStage(wording)).toBeUndefined();
  });

  it('requires the anonymous search form', () => {
    expect(() => validateDpdPlBootstrap(landing)).not.toThrow();
    for (const body of ['', landing.replace('./parcelDetails', 'https://other.test/parcelDetails'), landing.replace('name="p1"', 'name="other"'),
      landing.replace('value="1"', 'value="5"'), landing + landing]) {
      expect(() => validateDpdPlBootstrap(body)).toThrowError(expect.objectContaining({ kind: 'schema' }));
    }
    expect(() => validateDpdPlBootstrap('<html><head><title>Just a moment...</title></head></html>')).toThrowError(expect.objectContaining({ kind: 'challenge' }));
  });

  it('opens an English session, then posts only the number with that session', async () => {
    const fetcher = vi.fn<typeof fetch>(async (url, init): Promise<Response> => {
      const index = fetcher.mock.calls.length - 1;
      expect(init).toMatchObject({ cache: 'no-store', redirect: 'manual' });
      expect(init?.signal).toBeInstanceOf(AbortSignal);
      const headers = new Headers(init?.headers);
      expect(headers.get('user-agent')).toBeTruthy();
      expect(headers.has('authorization')).toBe(false);
      if (index === 0) {
        expect(String(url)).toBe('https://tracktrace.dpd.com.pl/EN/findParcel');
        expect(init?.method).toBeUndefined();
        expect(headers.has('cookie')).toBe(false);
        return page();
      }
      expect(String(url)).toBe('https://tracktrace.dpd.com.pl/EN/findPackage');
      expect(init?.method).toBe('POST');
      expect(String(init?.body)).toBe(`q=${NUMBER}&typ=1`);
      expect(headers.get('cookie')).toBe('JSESSIONID=synthetic~session; __cf_bm=synthetic.bot-score_1');
      expect(headers.get('x-requested-with')).toBe('XMLHttpRequest');
      return reply();
    });
    const instance = adapter(environment(fetcher));
    expect(await instance.track({ number: '9999 0000 0000 1u', postcode: 'PRIVATE_SYNTHETIC_POSTCODE' })).toMatchObject({ status: 'delivered' });
    expect(fetcher).toHaveBeenCalledTimes(2);
  });

  it('needs a fresh session for every lookup and refuses a missing one', async () => {
    for (const cookies of [[], ['JSESSIONID=; Path=/'], ['JSESSIONID=bad value; Path=/'], [COOKIES[1]!]]) {
      const fetcher = vi.fn(async () => page(cookies)) as unknown as typeof fetch;
      await expect(new DpdPlTracker({ fetcher }).fetch(NUMBER)).rejects.toMatchObject({ kind: 'indeterminate' });
      expect(fetcher).toHaveBeenCalledTimes(1);
    }
    const fetcher = vi.fn().mockResolvedValueOnce(page()).mockResolvedValueOnce(reply(absent()))
      .mockResolvedValueOnce(page([COOKIES[0]!])).mockResolvedValueOnce(reply(absent()));
    const tracker = new DpdPlTracker({ fetcher: fetcher as unknown as typeof fetch });
    await expect(tracker.fetch(NUMBER)).rejects.toMatchObject({ kind: 'not_found' });
    await expect(tracker.fetch(NUMBER)).rejects.toMatchObject({ kind: 'not_found' });
    expect(new Headers(fetcher.mock.calls[2]![1].headers).has('cookie')).toBe(false);
    expect(new Headers(fetcher.mock.calls[3]![1].headers).get('cookie')).toBe('JSESSIONID=synthetic~session');
  });

  it('recognizes a known package and treats only the no-trace answer as unknown', async () => {
    const positive = vi.fn().mockResolvedValueOnce(page()).mockResolvedValueOnce(reply());
    const instance = adapter(environment(positive));
    expect(await instance.recognize!('invalid')).toEqual({ known: false });
    expect(positive).not.toHaveBeenCalled();
    expect(await instance.recognize!(NUMBER)).toEqual({ known: true, lastActivityAt: '2026-03-05T13:10:00.000Z', finished: true });
    const absentLookup = vi.fn().mockResolvedValueOnce(page()).mockResolvedValueOnce(reply(absent()));
    expect(await adapter(environment(absentLookup as unknown as typeof fetch)).recognize!(NUMBER)).toEqual({ known: false });
    const outage = vi.fn().mockResolvedValueOnce(page()).mockResolvedValueOnce(reply('<html>Unavailable</html>'));
    await expect(adapter(environment(outage as unknown as typeof fetch)).recognize!(NUMBER)).rejects.toMatchObject({ kind: 'indeterminate' });
  });

  it('keeps the HTTP failure taxonomy at both steps and bounds bodies', async () => {
    for (const [status, kind] of [[404, 'indeterminate'], [410, 'indeterminate'], [302, 'indeterminate'], [403, 'challenge'], [429, 'rate_limited'], [503, 'maintenance']] as const) {
      for (const step of [0, 1]) {
        const fetcher = vi.fn();
        if (step) fetcher.mockResolvedValueOnce(page());
        fetcher.mockResolvedValueOnce(new Response(absent(), { status, headers: status === 302 ? { Location: '/elsewhere' } : {} }));
        await expect(new DpdPlTracker({ fetcher: fetcher as unknown as typeof fetch }).fetch(NUMBER)).rejects.toMatchObject({ kind });
        expect(fetcher).toHaveBeenCalledTimes(step + 1);
      }
    }
    const fetcher = vi.fn(async () => new Response(new Uint8Array(1_000_001))) as unknown as typeof fetch;
    await expect(new DpdPlTracker({ fetcher }).fetch(NUMBER)).rejects.toThrow('unexpectedly large');
  });

  it('honors cancellation and the whole-lookup budget', async () => {
    const immediate = vi.fn(async () => page()) as unknown as typeof fetch;
    await expect(new DpdPlTracker({ fetcher: immediate }).fetch(NUMBER, { signal: AbortSignal.abort() })).rejects.toBeInstanceOf(Error);
    await expect(new DpdPlTracker({ fetcher: immediate }).fetch(NUMBER, { budgetMs: 0 })).rejects.toMatchObject({ kind: 'budget' });
    expect(immediate).not.toHaveBeenCalled();
    for (const step of [0, 1]) {
      const fetcher = vi.fn<typeof fetch>(async (): Promise<Response> => {
        const index = fetcher.mock.calls.length - 1;
        // A transport that finishes after ignoring its cancellation.
        if (index === step) await new Promise(resolve => setTimeout(resolve, 35));
        return index === 0 ? page() : reply();
      });
      await expect(new DpdPlTracker({ fetcher }).fetch(NUMBER, { budgetMs: 20.5 })).rejects.toMatchObject({ kind: 'budget' });
      expect(fetcher).toHaveBeenCalledTimes(step + 1);
    }
  });
});

describe('DPD Poland waybills in the group\'s guest service', () => {
  // DPD's guest login, then its reply naming the waybill whole, each milestone once.
  const milestone = (description: string, eventDateAndTime: string) => ({ status: 1, description, eventDateAndTime, eventDateAndTimeZoneId: '+01:00', city: null, countryCode: null });
  const groupReply = (parcelNumber = NUMBER) => Response.json({ parcelNumber, shipmentId: parcelNumber, parcelSearchType: 'BY_PARCEL_NUMBER',
    status: { status: 3, description: 'AT_DELIVERY_CENTER', eventDateAndTime: '2026-01-07T02:14:43', eventDateAndTimeZoneId: '+01:00', countryCode: 'PL' },
    parcelHistory: [milestone('PARCEL_HANDED', '2026-01-05T20:29:52'), milestone('IN_TRANSIT', '2026-01-07T02:14:43'), milestone('AT_DELIVERY_CENTER', '2026-01-07T02:14:43')] });
  const login = [
    () => Response.json({ fid: 'synthetic-fid', authToken: { token: 'synthetic-installation', expiresIn: '604800s' } }),
    () => Response.json({ entries: { basic_dpd_token: 'c3ludGhldGljOnRva2Vu' } }), // gitleaks:allow
    () => Response.json({ access_token: 'synthetic-access', expires_in: 3600 }),
  ];
  const lookup = (...group: Response[]) => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValueOnce(page()).mockResolvedValueOnce(reply(absent()));
    for (const response of [...login.map(make => make()), ...group]) fetcher.mockResolvedValueOnce(response);
    return fetcher;
  };

  it('asks the group\'s guest service for a waybill the tracker has no trace of, and reads its milestones', async () => {
    const fetcher = lookup(groupReply());
    const result = await adapter(environment(fetcher)).track({ number: NUMBER });
    expect(result).toMatchObject({ status: 'in_transit', history_truncated: true });
    expect(result.events?.map(event => [event.provider_code, event.time])).toEqual([
      ['AT_DELIVERY_CENTER', '2026-01-07T02:14:43+01:00'], ['IN_TRANSIT', '2026-01-07T02:14:43+01:00'], ['PARCEL_HANDED', '2026-01-05T20:29:52+01:00'],
    ]);
    // DPD Poland's map reads the group's codes as DPD's map does, leaving the same milestones unmapped on purpose.
    for (const code of ['PARCEL_HANDED', 'IN_TRANSIT', 'AT_DELIVERY_CENTER']) {
      expect(statusMapAnswer({ carrier: 'dpd-pl', providerCode: code, description: 'Synthetic label' }), code).toMatchObject({ kind: 'intentional_gap' });
    }
    expect(statusMapAnswer({ carrier: 'dpd-pl', providerCode: 'DELIVERED', description: 'Delivered' })).toEqual({ kind: 'mapped', stage: 'delivered' });
    const url = new URL(String(fetcher.mock.calls.at(-1)![0]));
    expect(url.pathname).toBe(`/concept/webservice/v10/parcels/details/${NUMBER}`);
    expect(url.searchParams.get('continueWithoutVerification')).toBe('true');
    // Recognition reads DPD Poland's tracker alone.
    const absentLookup = vi.fn().mockResolvedValueOnce(page()).mockResolvedValueOnce(reply(absent()));
    expect(await adapter(environment(absentLookup as unknown as typeof fetch)).recognize!(NUMBER)).toEqual({ known: false });
    expect(absentLookup).toHaveBeenCalledTimes(2);
  });

  it('needs both to call a waybill unknown, and binds the group\'s reply to the whole waybill', async () => {
    const clock = fakeBudgetClock();
    await expect(clock.settle(adapter(environment(lookup(new Response('', { status: 404 })))).track({ number: NUMBER }))).rejects.toMatchObject({ kind: 'not_found' });
    await expect(clock.settle(adapter(environment(lookup(new Response('', { status: 503 })))).track({ number: NUMBER }))).rejects.not.toMatchObject({ kind: 'not_found' });
    await expect(clock.settle(adapter(environment(lookup(groupReply(SECOND)))).track({ number: NUMBER }))).rejects.toMatchObject({ kind: 'schema' });
  });

  it('leaves a parcel number, the tracker\'s history and its other failures to the tracker', async () => {
    const group = vi.fn(async () => { throw new Error('not asked'); });
    const parcel = '13000000000001';
    const absentParcel = vi.fn().mockResolvedValueOnce(page()).mockResolvedValueOnce(reply(absent(parcel)));
    await expect(new DpdPlTracker({ fetcher: absentParcel as unknown as typeof fetch, group }).fetch(parcel)).rejects.toMatchObject({ kind: 'not_found' });
    const known = vi.fn().mockResolvedValueOnce(page()).mockResolvedValueOnce(reply());
    await expect(new DpdPlTracker({ fetcher: known as unknown as typeof fetch, group }).fetch(NUMBER)).resolves.toMatchObject({ status: expect.any(String) });
    const outage = vi.fn().mockResolvedValueOnce(page()).mockResolvedValueOnce(reply('<html>Unavailable</html>'));
    await expect(new DpdPlTracker({ fetcher: outage as unknown as typeof fetch, group }).fetch(NUMBER)).rejects.toMatchObject({ kind: 'indeterminate' });
    expect(group).not.toHaveBeenCalled();
  });
});

describe('DPD Poland in Polish', () => {
  // A parcel's scans worded on each page, newest first, where both are seen.
  const ROWS: [string, string, string, string, string][] = [
    ['2026-07-06', '10:00:00', 'Mail notification', 'Powiadomienie mail', 'XX1'],
    ['2026-07-06', '09:55:00', 'Parcel delivered<br>Recipient: JANE EXAMPLE', 'Przesyłka doręczona <br>Odbiorca:&nbsp;JANE EXAMPLE', 'ZZ1'],
    ['2026-07-06', '08:00:00', 'Parcel dispatched to be delivered', 'Wydanie do doręczenia za granicą', ''],
    ['2026-07-06', '07:00:00', 'Parcel received by DPD depot', 'Przyjęcie przesyłki w oddziale doręczenia za granicą', ''],
    ['2026-07-05', '16:00:00', 'Parcel received by DPD depot', 'Przeładunek w sortowni za granicą', ''],
    ['2026-07-04', '02:00:00', 'Sent outside Poland', 'Przekazano za granicę', 'ZZ2'],
    ['2026-07-03', '18:00:00', 'Parcel received by DPD depot', 'Przyjęcie przesyłki w oddziale DPD', 'ZZ2'],
    ['2026-07-03', '17:00:00', 'Parcel collected by courier', 'Przesyłka odebrana przez Kuriera', ''],
    ['2026-07-03', '12:00:00', 'SMS notification', 'Powiadomienie SMS', 'XX1'],
    ['2026-07-03', '11:00:00', 'Parcel dropped-off in pickup point', 'Nadanie przesyłki w punkcie Pickup', 'ZZ2/PL99001'],
    ['2026-07-02', '10:00:00', 'Registered parcel data, parcel not dispatched yet', 'Zarejestrowano dane przesyłki, przesyłka jeszcze nienadana', ''],
  ];
  const english = history(...ROWS.map(([day, time, en, , depot]) => [day, time, en, depot] as [string, string, string, string]));
  const polish = inPolish(history(...ROWS.map(([day, time, , pl, depot]) => [day, time, pl, depot] as [string, string, string, string])));
  const unworded = (result: CarrierResult) => ({ ...result, last_status_text: undefined, events: result.events!.map(event => ({ ...event, description: undefined })) });
  // A session opened in the language its path names, and the reply that language gives.
  const fetcherFor = (replies: { en: () => Response; pl: () => Response }) => vi.fn<typeof fetch>(async (url) => {
    const path = new URL(String(url)).pathname;
    const answer = path.startsWith('/EN/') ? replies.en : replies.pl;
    return path.endsWith('/findParcel') ? page() : answer();
  });
  const paths = (fetcher: ReturnType<typeof fetcherFor>) => fetcher.mock.calls.map(([url]) => new URL(String(url)).pathname);

  it('reads the Polish page as it reads the English one', () => {
    const fromEnglish = parseDpdPl(english, NUMBER);
    const fromPolish = parseDpdPl(polish, NUMBER);
    expect(unworded(fromPolish)).toEqual(unworded(fromEnglish));
    expect(fromEnglish).toMatchObject({ status: 'delivered', last_status_text: 'Parcel delivered' });
    expect(fromPolish).toMatchObject({ status: 'delivered', last_status_text: 'Przesyłka doręczona', delivered_at: '2026-07-06T09:55:00+02:00' });
    expect(fromPolish.signed_by).toBe('JANE EXAMPLE');
    // Every Polish wording reads as its English twin, whatever scans surround it.
    for (const [wording, twin] of Object.entries(DPD_PL_POLISH)) {
      expect(dpdPlScanStage(wording), wording).toBe(dpdPlScanStage(twin));
      expect(isDpdPlCollection(wording), wording).toBe(isDpdPlCollection(twin));
      expect(isDpdPlNotice(wording), wording).toBe(isDpdPlNotice(twin));
    }
  });

  it('asks for the Polish page for a Polish reader and for the English one otherwise', async () => {
    for (const [language, asked] of [['pl', 'pl'], ['pl-PL', 'pl'], ['de', 'en'], [null, 'en']] as const) {
      const fetcher = fetcherFor({ en: () => reply(english), pl: () => reply(polish) });
      const result = await adapter(environment(fetcher)).track({ number: NUMBER, language });
      expect(paths(fetcher)).toEqual(asked === 'pl' ? ['/findParcel', '/findPackage'] : ['/EN/findParcel', '/EN/findPackage']);
      expect(result.last_status_text).toBe(asked === 'pl' ? 'Przesyłka doręczona' : 'Parcel delivered');
    }
  });

  it('asks again in English when the Polish page has a wording the map has no English for', async () => {
    const unread = inPolish(history(['2026-07-07', '09:00:00', 'Nowe zdarzenie syntetyczne', 'ZZ1'],
      ...ROWS.map(([day, time, , pl, depot]) => [day, time, pl, depot] as [string, string, string, string])));
    const fetcher = fetcherFor({ en: () => reply(english), pl: () => reply(unread) });
    expect(await adapter(environment(fetcher)).track({ number: NUMBER, language: 'pl' })).toEqual(parseDpdPl(english, NUMBER));
    expect(paths(fetcher)).toEqual(['/findParcel', '/findPackage', '/EN/findParcel', '/EN/findPackage']);
    // Without the English page, the Polish one stands.
    const failing = fetcherFor({ en: () => new Response('', { status: 503 }), pl: () => reply(unread) });
    expect(await adapter(environment(failing)).track({ number: NUMBER, language: 'pl' })).toEqual(parseDpdPl(unread, NUMBER));
  });

  it('lets a scan worded in one language take over the row stored in the other', () => {
    const policy = sameInstantIdentityPolicy('dpd-pl', { supportsScanMatching: true })!;
    const scan = (event: CarrierEvent) => ({ stage: event.stage ?? '', description: event.description ?? '', location: event.location ?? '', providerCode: '' });
    const fromEnglish = parseDpdPl(english, NUMBER).events!.map(scan);
    const fromPolish = parseDpdPl(polish, NUMBER).events!.map(scan);
    for (const [index, row] of fromEnglish.entries()) {
      expect(policy.matches!(fromPolish[index]!, row), String(index)).toBe(true);
      expect(policy.matches!(row, fromPolish[index]!), String(index)).toBe(true);
    }
    // At one instant, a notice and a movement stay apart.
    expect(policy.matches!(fromPolish[0]!, fromEnglish[1]!)).toBe(false);
    expect(policy.matches!({ ...fromPolish[1]!, description: 'Zwrot przesyłki' }, fromEnglish[1]!)).toBe(false);
  });
});

describe('DPD Poland parcels sent on to a new address', () => {
  const THIRD = '9999000000003U';
  const own = (number: string, ...rows: [string, string, string, string][]) => history(...rows).replaceAll(NUMBER, number);
  const readdressed = (number: string, next: string, day: string, ...rest: [string, string, string, string][]) => own(number,
    [day, '10:43:30', 'Parcel readdressed according to instructions<br>New parcel number:&nbsp;<a href="./parcelDetails?p1=NEXT" class="underline">NEXT</a>', 'ZZ1'],
    ...rest).replaceAll('NEXT', next);
  const collected = (day: string): [string, string, string, string][] => [[day, '12:05:00', 'Mail notification', 'XX1'], [day, '12:01:09', 'Parcel collected by courier', ''],
    [day, '08:00:00', 'Registered parcel data, parcel not dispatched yet', '']];
  const pages = (answers: Record<string, string>) => vi.fn<typeof fetch>(async (url, init) => {
    if (new URL(String(url)).pathname.endsWith('/findParcel')) return page();
    return reply(answers[new URLSearchParams(String(init?.body)).get('q')!] ?? 'unavailable');
  });

  it('follows the parcel under each new number, as one history', async () => {
    const fetcher = pages({ [NUMBER]: readdressed(NUMBER, SECOND, '2026-07-02', ...collected('2026-07-01')),
      [SECOND]: readdressed(SECOND, THIRD, '2026-07-04', ...collected('2026-07-03')),
      [THIRD]: own(THIRD, ['2026-07-06', '09:00:00', 'Parcel delivered<br>Recipient: JANE EXAMPLE', 'ZZ1'], ...collected('2026-07-05')) });
    const result = normalizeCarrierResult(await new DpdPlTracker({ fetcher }).fetch(NUMBER));
    expect(result).toMatchObject({ status: 'delivered', current_stage: 'delivered', delivered_at: '2026-07-06T09:00:00+02:00', signed_by: 'JANE EXAMPLE',
      delivery_carrier: 'dpd-pl', delivery_tracking_number: THIRD });
    expect(result.events?.map(event => event.stage)).toEqual(['delivered', 'in_transit', 'in_transit', 'in_transit',
      'in_transit', 'in_transit', 'in_transit', 'in_transit', 'in_transit', 'accepted', 'accepted', 'registered']);
    expect(deliveryHandoff('dpd-pl', NUMBER, result)).toBeNull();
    // The packages are those listed beside the number asked.
    expect(result).toMatchObject({ shipment_number: NUMBER, piece_numbers: [NUMBER, SECOND] });
  });

  it('keeps what it read when the new number has no history yet, and never follows a number twice', async () => {
    const first = readdressed(NUMBER, SECOND, '2026-07-02', ...collected('2026-07-01'));
    const result = await new DpdPlTracker({ fetcher: pages({ [NUMBER]: first, [SECOND]: absent(SECOND) }) }).fetch(NUMBER);
    expect(result).toEqual(parseDpdPl(first, NUMBER));
    expect(result).toMatchObject({ current_stage: 'in_transit', delivery_tracking_number: SECOND });
    expect(result).not.toHaveProperty('history_truncated');
    // A page that can't be read hides scans the parcel may have.
    expect(await new DpdPlTracker({ fetcher: pages({ [NUMBER]: first }) }).fetch(NUMBER)).toEqual({ ...parseDpdPl(first, NUMBER), history_truncated: true });
    const circling = pages({ [NUMBER]: first, [SECOND]: readdressed(SECOND, NUMBER, '2026-07-04', ...collected('2026-07-03')) });
    expect((await new DpdPlTracker({ fetcher: circling }).fetch(NUMBER)).events).toHaveLength(8);
    expect(circling).toHaveBeenCalledTimes(4);
  });

  it('gives the first history when the lookup of the new number hangs, and still stops when the caller does', async () => {
    const first = readdressed(NUMBER, SECOND, '2026-07-02', ...collected('2026-07-01'));
    const hanging = () => {
      const answers = [page(), reply(first)];
      return vi.fn<typeof fetch>(async (_url, init) => answers.shift() ?? await new Promise<Response>((_, reject) => {
        init!.signal!.addEventListener('abort', () => { reject(init!.signal!.reason as Error); }, { once: true });
      }));
    };
    expect(await new DpdPlTracker({ fetcher: hanging() }).fetch(NUMBER, { budgetMs: 700 })).toEqual({ ...parseDpdPl(first, NUMBER), history_truncated: true });
    const caller = new AbortController();
    setTimeout(() => { caller.abort(new Error('synthetic cancellation')); }, 50);
    await expect(new DpdPlTracker({ fetcher: hanging() }).fetch(NUMBER, { budgetMs: 5_000, signal: caller.signal })).rejects.toThrow('synthetic cancellation');
  });
});

describe('DPD Poland exports that Chronopost delivers', () => {
  const PARCEL = '13000000000001';
  // A parcel's scans up to the export, newest first, as each page words them.
  const EXPORTED: [string, string, string, string, string][] = [
    ['2026-07-04', '02:00:00', 'Sent outside Poland', 'Przekazano za granicę', 'ZZ2'],
    ['2026-07-03', '18:00:00', 'Parcel received by DPD depot', 'Przyjęcie przesyłki w oddziale DPD', 'ZZ2'],
    ['2026-07-03', '17:00:00', 'Parcel collected by courier', 'Przesyłka odebrana przez Kuriera', ''],
  ];
  const exported = (number: string, rows = EXPORTED, polish = false) => {
    const body = history(...rows.map(([day, time, en, pl, depot]) => [day, time, polish ? pl : en, depot] as [string, string, string, string]))
      .replaceAll(NUMBER, number);
    return polish ? inPolish(body) : body;
  };
  const dpdPl = (body: string) => vi.fn<typeof fetch>(async (url) => new URL(String(url)).pathname.endsWith('/findParcel') ? page() : reply(body));
  const held: CarrierResult = { status: 'in_transit', events: [{ time: '2026-07-05T00:05:00+02:00', description: 'Synthetic Chronopost scan' }] };

  it('names Chronopost for a parcel it holds once DPD Poland\'s page ends at the export', async () => {
    for (const polish of [false, true]) {
      const onward = vi.fn<DpdPlOnwardLookup>(async () => held);
      const result = await new DpdPlTracker({ fetcher: dpdPl(exported(PARCEL, EXPORTED, polish)), onward }).fetch(PARCEL, {}, polish ? 'pl' : 'en');
      expect(result).toEqual({ ...parseDpdPl(exported(PARCEL, EXPORTED, polish), PARCEL), delivery_carrier: 'chronopost', delivery_tracking_number: PARCEL });
      expect(onward).toHaveBeenCalledWith(PARCEL, { signal: expect.any(AbortSignal), budgetMs: expect.any(Number) });
      expect(deliveryHandoff('dpd-pl', PARCEL, result)).toEqual({ carrier: 'chronopost', number: PARCEL, basis: 'partner' });
    }
  });

  it('names no one when Chronopost has no record of the parcel or fails', async () => {
    for (const answer of [async () => { throw new NotFoundError('Chronopost'); }, async () => { throw new Error('synthetic outage'); },
      async () => ({ ...held, events: [] })]) {
      const result = await new DpdPlTracker({ fetcher: dpdPl(exported(PARCEL)), onward: vi.fn<DpdPlOnwardLookup>(answer) }).fetch(PARCEL);
      expect(result).toEqual(parseDpdPl(exported(PARCEL), PARCEL));
    }
  });

  it('asks Chronopost only about a fourteen-digit parcel whose newest scan is the export', async () => {
    const onward = vi.fn<DpdPlOnwardLookup>(async () => held);
    // The page went on with the destination network's scans.
    const abroad: [string, string, string, string, string] = ['2026-07-05', '16:00:00', 'Parcel received by DPD depot', 'Przeładunek w sortowni za granicą', ''];
    expect(await new DpdPlTracker({ fetcher: dpdPl(exported(PARCEL, [abroad, ...EXPORTED])), onward }).fetch(PARCEL))
      .not.toHaveProperty('delivery_carrier');
    // DPD Poland's own waybill.
    expect(await new DpdPlTracker({ fetcher: dpdPl(exported(NUMBER)), onward }).fetch(NUMBER)).not.toHaveProperty('delivery_carrier');
    // Recognition reads DPD Poland's tracker alone.
    const fetcher = dpdPl(exported(PARCEL));
    expect(await adapter(environment(fetcher)).recognize!(PARCEL)).toMatchObject({ known: true });
    expect(fetcher.mock.calls.map(([url]) => new URL(String(url)).hostname)).toEqual(['tracktrace.dpd.com.pl', 'tracktrace.dpd.com.pl']);
    expect(onward).not.toHaveBeenCalled();
  });

  it('asks Chronopost\'s tracker under the same number, and lets a cancellation through', async () => {
    const chronopost = '<s:Envelope xmlns:s="http://schemas.xmlsoap.org/soap/envelope/"><s:Body><t:trackSkybillV2Response xmlns:t="http://cxf.tracking.soap.chronopost.fr/">'
      + '<return><errorCode>0</errorCode><listEventInfoComp><events><code>SC</code><eventDate>2026-07-05T00:05:00+02:00</eventDate>'
      + `<eventLabel>Tri effectué dans l'agence de départ</eventLabel><officeLabel>EXAMPLE HUB</officeLabel></events><skybillNumber>${PARCEL}</skybillNumber>`
      + '</listEventInfoComp></return></t:trackSkybillV2Response></s:Body></s:Envelope>';
    const fetcher = vi.fn<typeof fetch>(async (url) => {
      const { hostname, pathname } = new URL(String(url));
      if (hostname === 'ws.chronopost.fr') return new Response(chronopost, { headers: { 'Content-Type': 'text/xml' } });
      return pathname.endsWith('/findParcel') ? page() : reply(exported(PARCEL));
    });
    expect(await adapter(environment(fetcher)).track({ number: PARCEL })).toMatchObject({ delivery_carrier: 'chronopost', delivery_tracking_number: PARCEL });
    // Chronopost's SOAP lookup, which its public page's delivery estimate may follow.
    const lookup = fetcher.mock.calls.find(([url]) => new URL(String(url)).hostname === 'ws.chronopost.fr');
    expect(String(lookup![1]!.body)).toContain(`<skybillNumber>${PARCEL}</skybillNumber>`);
    const controller = new AbortController();
    const onward = vi.fn<DpdPlOnwardLookup>(async () => { controller.abort(); throw new Error('synthetic cancellation'); });
    await expect(new DpdPlTracker({ fetcher: dpdPl(exported(PARCEL)), onward }).fetch(PARCEL, { signal: controller.signal })).rejects.toThrow();
  });
});

describe('DPD Poland exports that DPD France delivers', () => {
  const PARCEL = '13000000000002';
  type Row = [string, string, string, string, string];
  const EXPORT: Row[] = [
    ['2026-07-04', '02:00:00', 'Sent outside Poland', 'Przekazano za granicę', 'ZZ2'],
    ['2026-07-03', '18:00:00', 'Parcel received by DPD depot', 'Przyjęcie przesyłki w oddziale DPD', 'ZZ2'],
    ['2026-07-03', '17:00:00', 'Parcel collected by courier', 'Przesyłka odebrana przez Kuriera', ''],
  ];
  // The destination network's scans, which the page goes on with.
  const ABROAD: Row[] = [
    ['2026-07-07', '08:30:00', 'Parcel dispatched to be delivered', 'Wydanie do doręczenia za granicą', ''],
    ['2026-07-07', '07:00:00', 'Parcel received by DPD depot', 'Przyjęcie przesyłki w oddziale doręczenia za granicą', ''],
  ];
  const body = (rows: Row[], number = PARCEL, polish = false) => {
    const text = history(...rows.map(([day, time, en, pl, depot]) => [day, time, polish ? pl : en, depot] as [string, string, string, string]))
      .replaceAll(NUMBER, number);
    return polish ? inPolish(text) : text;
  };
  const dpdPl = (text: string) => vi.fn<typeof fetch>(async (url) => new URL(String(url)).pathname.endsWith('/findParcel') ? page() : reply(text));

  it('names DPD France for a parcel DPD\'s group service places at a French delivery depot', async () => {
    for (const polish of [false, true]) {
      const france = vi.fn<DpdPlFranceLookup>(async () => true);
      const text = body([...ABROAD, ...EXPORT], PARCEL, polish);
      const result = await new DpdPlTracker({ fetcher: dpdPl(text), france }).fetch(PARCEL, {}, polish ? 'pl' : 'en');
      expect(result).toEqual({ ...parseDpdPl(text, PARCEL), delivery_carrier: 'dpd-fr', delivery_tracking_number: PARCEL });
      expect(result.current_stage).toBe('out_for_delivery');
      expect(france).toHaveBeenCalledWith(PARCEL, { signal: expect.any(AbortSignal), budgetMs: expect.any(Number) });
      expect(deliveryHandoff('dpd-pl', PARCEL, result)).toEqual({ carrier: 'dpd-fr', number: PARCEL, basis: 'partner' });
    }
    // Chronopost first when the page ends at the export, then DPD France when Chronopost has no record.
    const onward = vi.fn<DpdPlOnwardLookup>(async () => { throw new NotFoundError('Chronopost'); });
    expect(await new DpdPlTracker({ fetcher: dpdPl(body(EXPORT)), onward, france: async () => true }).fetch(PARCEL))
      .toMatchObject({ delivery_carrier: 'dpd-fr', delivery_tracking_number: PARCEL });
    expect(onward).toHaveBeenCalledOnce();
  });

  it('names no one when the group service places the parcel elsewhere or fails', async () => {
    for (const france of [async () => false, async () => { throw new Error('synthetic outage'); }]) {
      const text = body([...ABROAD, ...EXPORT]);
      expect(await new DpdPlTracker({ fetcher: dpdPl(text), france: vi.fn<DpdPlFranceLookup>(france) }).fetch(PARCEL))
        .toEqual(parseDpdPl(text, PARCEL));
    }
  });

  it('asks only about a fourteen-digit parcel sent abroad that is still on its way', async () => {
    const france = vi.fn<DpdPlFranceLookup>(async () => true);
    const delivered: Row = ['2026-07-07', '14:00:00', 'Parcel delivered', 'Przesyłka doręczona', ''];
    const back: Row = ['2026-07-07', '14:00:00', 'Return of an export shipment', 'Return of an export shipment', ''];
    for (const [number, rows] of [[PARCEL, [delivered, ...ABROAD, ...EXPORT]], [PARCEL, [back, ...ABROAD, ...EXPORT]],
      [PARCEL, EXPORT.slice(1)], [NUMBER, [...ABROAD, ...EXPORT]]] as [string, Row[]][]) {
      expect(await new DpdPlTracker({ fetcher: dpdPl(body(rows, number)), france }).fetch(number)).not.toHaveProperty('delivery_carrier');
    }
    expect(france).not.toHaveBeenCalled();
  });

  it('asks DPD\'s group service through the adapter, and lets a cancellation through', async () => {
    const fetcher = vi.fn<typeof fetch>(async (url) => {
      const { hostname, pathname } = new URL(String(url));
      if (hostname !== 'tracktrace.dpd.com.pl') return new Response('', { status: 503 });
      return pathname.endsWith('/findParcel') ? page() : reply(body([...ABROAD, ...EXPORT]));
    });
    expect(await adapter(environment(fetcher)).track({ number: PARCEL })).not.toHaveProperty('delivery_carrier');
    // The group service's lookup started, and its failure left DPD Poland's answer as it was.
    expect(fetcher.mock.calls.some(([url]) => new URL(String(url)).hostname !== 'tracktrace.dpd.com.pl')).toBe(true);
    const controller = new AbortController();
    const france = vi.fn<DpdPlFranceLookup>(async () => { controller.abort(); throw new Error('synthetic cancellation'); });
    await expect(new DpdPlTracker({ fetcher: dpdPl(body([...ABROAD, ...EXPORT])), france }).fetch(PARCEL, { signal: controller.signal })).rejects.toThrow();
  });
});
