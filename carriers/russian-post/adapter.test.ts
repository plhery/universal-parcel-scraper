import { describe, expect, it, vi } from 'vitest';
import { CHECKSUMS } from '../../core/detection/checksums.js';
import { sameInstantIdentityPolicy } from '../../core/catalog/eventIdentity.js';
import { statusMapAnswer } from '../../core/catalog/statusMaps.js';
import { withReturnStates } from '../../core/status/returnState.js';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { adapter, RUSSIAN_POST_ENDPOINT, RussianPostTracker } from './adapter.js';
import { parseRussianPost, russianPostNumber } from './parser.js';
import { russianPostEnglish, russianPostOperation, russianPostPlace } from './status.js';

const NUMBER = '8546073916204' + [...'0123456789'].find(digit => CHECKSUMS.gs1('8546073916204' + digit))!;
const row = (operationType = 2, operationAttr = 6, humanStatus = 'Delivered to the addressee', date = '2026-03-12T16:58:40.000+07:00') => ({
  operationType, operationAttr, humanStatus, humanOperationStatus: null, date, cityName: 'Sample City', countryName: 'Russia', description: 'PRIVATE extra detail', index: '000000',
});
const fixture = () => [{ userTrackingItemId: 'PRIVATE account field', trackingItem: { barcode: NUMBER, globalStatus: 'ARCHIVED',
  isReturned: false, lastOperationDateTime: '2026-03-12T16:58:40.000+00:00', sender: 'PRIVATE sender', recipient: 'Jane Example',
  trackingHistoryItemList: [row(), row(8, 18, 'Forwarded to the postman', '2026-03-12T09:41:17.000+07:00')],
  futurePathList: [row(2, 25, 'Delivered', '2027-01-01T00:00:00.000+07:00')], hiddenHistoryList: [],
} }];
const carrier = (fetcher: typeof fetch) => adapter({ fetcher, recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null, userAgent: 'SyntheticHost/1.0' });

describe('Russian Post anonymous tracking', () => {
  it('uses the whole code in one anonymous request, without a page bootstrap or account', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(new Response(JSON.stringify(fixture())));
    const result = await carrier(fetcher).track({ number: NUMBER }, { budgetMs: 2000.5 });
    expect(fetcher).toHaveBeenCalledTimes(1);
    const url = new URL(String(fetcher.mock.calls[0]![0]));
    expect(url.origin + url.pathname).toBe(RUSSIAN_POST_ENDPOINT);
    expect(url.searchParams.get('track-numbers')).toBe(NUMBER);
    expect(url.searchParams.get('language')).toBe('en');
    const options = fetcher.mock.calls[0]![1]!;
    expect(options).toMatchObject({ signal: expect.any(AbortSignal), headers: { 'User-Agent': 'SyntheticHost/1.0' } });
    for (const header of ['Authorization', 'Cookie', 'csrf-token']) expect(new Headers(options.headers).has(header)).toBe(false);
    expect(result).toMatchObject({ status: 'delivered', current_stage: 'delivered', last_update: '2026-03-12T16:58:40.000+07:00', delivered_at: '2026-03-12T16:58:40.000+07:00',
      receiver_name: 'Jane Example' });
    expect(result.events?.map(event => event.location)).toEqual(['Sample City, 000000, Russia', 'Sample City, 000000, Russia']);
    expect(JSON.stringify(result)).not.toContain('PRIVATE');
  });

  it('names the office an item waits at, or was collected from, with its street, by the postcode of the scan', async () => {
    const waiting = row(8, 2, 'Available for pickup at the Post Office', '2026-03-11T18:00:00.000+07:00');
    const track = async (rows: ReturnType<typeof row>[], office: () => Response) => {
      const body = fixture(); Object.assign(body[0]!.trackingItem, { trackingHistoryItemList: rows });
      const asked: URL[] = [];
      const result = await carrier(async (input) => {
        const url = new URL(String(input));
        if (url.href.startsWith(RUSSIAN_POST_ENDPOINT)) return Response.json(body);
        asked.push(url);
        return office();
      }).track({ number: NUMBER });
      return { asked, result };
    };
    const office = (postalCode = '000000') => () => Response.json({ office: { postalCode, addressSource: 'Примерная ул, 5', phones: ['PRIVATE'] } });
    const point = 'Почтовое отделение № 000000\nПримерная ул, 5\n000000 Sample City';
    const atOffice = await track([waiting, row(8, 4, 'Departed from local distribution center', '2026-03-11T09:00:00.000+07:00')], office());
    expect(atOffice.result).toMatchObject({ current_stage: 'ready_for_pickup', pickup_point: point });
    expect(atOffice.asked.map((url) => [url.pathname, url.searchParams.get('postalCode')]))
      .toEqual([['/suggestions/v2/postoffices.get-office-with-historic-load', '000000']]);
    expect(atOffice.asked[0]!.searchParams.get('localDateTime')).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}$/);
    expect((await track([row(), waiting], office())).result).toMatchObject({ current_stage: 'delivered', pickup_point: point });
    // An unknown postcode is an empty object. That, another office or a failed read leaves the history as it is.
    for (const answer of [() => Response.json({}), office('111111'), () => new Response('', { status: 503 })]) {
      const { result } = await track([waiting], answer);
      expect(result).toMatchObject({ current_stage: 'ready_for_pickup' });
      expect(result).not.toHaveProperty('pickup_point');
    }
    // An item brought to the door, on its way or going back waits at no office of its recipient's.
    for (const rows of [[row(), row(8, 15, 'Forwarded to the courier', '2026-03-12T08:00:00.000+07:00'), waiting],
      [row(8, 4, 'Departed from local distribution center'), waiting], [waiting, row(3, 1, 'Return', '2026-03-10T09:00:00.000+07:00')]]) {
      expect((await track(rows, office())).asked).toEqual([]);
    }
  });

  it('shows when the office an item waits at is open, from the same read of the office', async () => {
    const day = (weekDayId: number, beginWorkTime?: string, endWorkTime?: string, ...lunches: [string, string][]) => ({ weekDayId, beginWorkTime, endWorkTime,
      lunches: lunches.map(([beginLunchTime, endLunchTime]) => ({ beginLunchTime, endLunchTime })) });
    const workingHours = [day(1, '08:00', '20:00'), day(2, '08:00', '20:00'), day(3, '11:00', '19:00', ['14:00', '15:00']), day(4), day(6, '09:00', '18:00'), day(7)];
    const office = { postalCode: '690000', addressSource: 'Примерная ул, 5', workingHours, closed: false, temporaryClosed: false, worksOnSaturdays: true, worksOnSundays: false };
    const waiting = { ...row(8, 2, 'Available for pickup at the Post Office', '2026-03-11T18:00:00.000+10:00'), index: '690000' };
    const track = async (more: object, rows = [waiting]) => {
      const body = fixture(); Object.assign(body[0]!.trackingItem, { trackingHistoryItemList: rows });
      return carrier(async (input) => Response.json(String(input).startsWith(RUSSIAN_POST_ENDPOINT) ? body : { office: { ...office, ...more } })).track({ number: NUMBER });
    };
    const result = await track({});
    // A break splits the day, a day off is closed, and the Friday the page leaves out is not told.
    expect(result).toMatchObject({ current_stage: 'ready_for_pickup', pickup_point: expect.stringContaining('№ 690000'), pickup_hours: { time_zone: 'Asia/Vladivostok',
      week: [[['08:00', '20:00']], [['08:00', '20:00']], [['11:00', '14:00'], ['15:00', '19:00']], [], null, [['09:00', '18:00']], []] } });
    // Its own mark for the weekend against the list, or times that can't be: that day is not told.
    expect((await track({ worksOnSundays: true, workingHours: [day(1, '08:00', '20:00', ['19:00', '21:00']), ...workingHours.slice(1)] })).pickup_hours?.week)
      .toEqual([null, [['08:00', '20:00']], [['11:00', '14:00'], ['15:00', '19:00']], [], null, [['09:00', '18:00']], null]);
    for (const more of [{ closed: true }, { temporaryClosed: true }, { workingHours: null }, { workingHours: [] }, { workingHours: ['08:00-20:00', { weekDayId: 1, lunches: 'none' }] }]) {
      const told = await track(more);
      expect(told, JSON.stringify(more)).toMatchObject({ current_stage: 'ready_for_pickup', pickup_point: expect.stringContaining('№ 690000') });
      expect(told, JSON.stringify(more)).not.toHaveProperty('pickup_hours');
    }
    const collected = await track({}, [{ ...row(), index: '690000' }, waiting]);
    expect(collected).toMatchObject({ current_stage: 'delivered', pickup_point: expect.stringContaining('№ 690000') });
    expect(collected).not.toHaveProperty('pickup_hours');
  });

  it('requires the whole identity and leaves fabricated IN_PROGRESS shells inconclusive', async () => {
    const body = fixture(); body[0]!.trackingItem.trackingHistoryItemList = [];
    body[0]!.trackingItem.globalStatus = 'IN_PROGRESS';
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async () => new Response(JSON.stringify(body)));
    await expect(carrier(fetcher).track({ number: NUMBER })).rejects.toMatchObject({ kind: 'indeterminate' });
    await expect(carrier(fetcher).recognize!(NUMBER)).rejects.toMatchObject({ kind: 'indeterminate' });
    for (const barcode of [NUMBER + 'EXTRA', 'ZZ000000014RU']) {
      expect(() => parseRussianPost([{ trackingItem: { ...fixture()[0]!.trackingItem, barcode } }], NUMBER)).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    }
    for (const data of [null, [], [fixture()[0], fixture()[0]], [{ trackingItem: null }]]) expect(() => parseRussianPost(data, NUMBER)).toThrow(expect.objectContaining({ kind: 'schema' }));
  });

  it('reads a mis-sent item forwarded to its office as on its way, and the delivery under attribute 34 as delivered', () => {
    const body = fixture(); Object.assign(body[0]!.trackingItem, { trackingHistoryItemList: [
      row(2, 34, 'Delivered', '2026-03-12T16:00:00.000+03:00'), row(8, 15, 'Forwarded to the courier', '2026-03-11T17:00:00.000+03:00'),
      row(4, 3, 'Forwarded to the correct address', '2026-03-10T12:00:00.000+03:00'),
      row(8, 2, 'Available for pickup at the Post Office', '2026-03-09T18:00:00.000+03:00')] });
    const result = parseRussianPost(body, NUMBER);
    expect(result.events!.map(event => [event.provider_code, event.stage, event.stage_source])).toEqual([
      ['2.34', 'delivered', 'carrier_map'], ['8.15', 'out_for_delivery', 'carrier_map'], ['4.3', 'in_transit', 'carrier_map'],
      ['8.2', 'ready_for_pickup', 'carrier_map']]);
    expect(result).toMatchObject({ status: 'delivered', current_stage: 'delivered' });
    expect(statusMapAnswer({ carrier: 'russian-post', providerCode: '4.3', description: 'Forwarded to the correct address' })).toEqual({ kind: 'mapped', stage: 'in_transit' });
    expect(statusMapAnswer({ carrier: 'russian-post', providerCode: '2.34', description: 'Delivered' }).kind).toBe('intentional_gap');
  });

  it('reads an item leaving Russia through customs, export and the carrier abroad by its codes', () => {
    const body = fixture(); Object.assign(body[0]!.trackingItem, { globalStatus: 'IN_PROGRESS', trackingHistoryItemList: [
      row(33, 1, 'Released from Russia', '2026-03-10T12:00:08.000+03:00'), row(10, 0, 'Prepared for shipment from Russia', '2026-03-10T12:00:00.000+03:00'),
      row(8, 5, 'Arrived at the customs of Russia', '2026-03-09T08:00:00.000+03:00')] });
    const result = parseRussianPost(body, NUMBER);
    expect(result.events!.map(event => [event.provider_code, event.stage, event.stage_source])).toEqual([
      ['33.1', 'in_transit', 'carrier_map'], ['10.0', 'in_transit', 'carrier_map'], ['8.5', 'customs', 'carrier_map']]);
    expect(result).toMatchObject({ status: 'in_transit', current_stage: 'in_transit' });
    expect(statusMapAnswer({ carrier: 'russian-post', providerCode: '11.0', description: 'Прием на таможню' })).toEqual({ kind: 'mapped', stage: 'customs' });
    // The destination's office of exchange receiving an item Russian Post sent abroad.
    expect(statusMapAnswer({ carrier: 'russian-post', providerCode: '9.0', description: 'Passed registration in Example' })).toEqual({ kind: 'mapped', stage: 'in_transit' });
    // The carrier's leg abroad, under either attribute it comes with.
    for (const code of ['31.14', '31.24']) {
      expect(statusMapAnswer({ carrier: 'russian-post', providerCode: code, description: 'Transportation' }), code).toEqual({ kind: 'mapped', stage: 'in_transit' });
    }
  });

  it("reads an item at the destination post's delivery office as on its way until a delivery was attempted, and one at a Russian office as waiting", () => {
    const stages = (country: string) => {
      const abroad = (type: number, attribute: number, wording: string, time: string) => ({ ...row(type, attribute, wording, time), cityName: null, countryName: country });
      const body = fixture(); Object.assign(body[0]!.trackingItem, { globalStatus: 'IN_PROGRESS', trackingHistoryItemList: [
        abroad(8, 2, 'Available for pickup at the Post Office', '2026-03-12T17:00:00.000+04:00'), abroad(12, 10, 'Attempted Delivery', '2026-03-12T10:02:00.000+04:00'),
        abroad(8, 2, 'Available for pickup at the Post Office', '2026-03-12T10:00:00.000+04:00'), abroad(8, 6, `Handed over for delivery within ${country}`, '2026-03-12T09:00:00.000+04:00')] });
      return parseRussianPost(body, NUMBER).events!.map(event => event.stage);
    };
    for (const country of ['Armenia', 'Moldova (Republic of)']) expect(stages(country), country).toEqual(['ready_for_pickup', 'failed_attempt', 'in_transit', 'in_transit']);
    expect(stages('Russia')).toEqual(['ready_for_pickup', 'failed_attempt', 'ready_for_pickup', 'in_transit']);
  });

  it("reads customs extending its hold as customs, abroad too, whatever the operation's attribute", () => {
    for (const code of ['24.0', '24.1', '24.1019']) {
      expect(statusMapAnswer({ carrier: 'russian-post', providerCode: code, description: 'Retained by customs in Example' }), code).toEqual({ kind: 'mapped', stage: 'customs' });
    }
    expect(statusMapAnswer({ carrier: 'russian-post', providerCode: '2.40', description: 'Retained by customs in Example' }).kind).not.toBe('mapped');
  });

  it('drops the minute-rounded copy of a scan that writes UTC\'s wall clock under the local offset', () => {
    const body = fixture(); Object.assign(body[0]!.trackingItem, { globalStatus: 'IN_PROGRESS', trackingHistoryItemList: [
      row(33, 1, 'Released from Russia', '2026-03-10T12:01:13.000+03:00'), row(10, 0, 'Prepared for shipment from Russia', '2026-03-10T12:01:05.000+03:00'),
      row(33, 1, 'Released from Russia', '2026-03-10T09:01:00.000+03:00'), row(8, 5, 'Arrived at the customs of Russia', '2026-03-09T09:00:00.000+03:00')] });
    expect(parseRussianPost(body, NUMBER).events!.map(event => event.time)).toEqual([
      '2026-03-10T12:01:13.000+03:00', '2026-03-10T12:01:05.000+03:00', '2026-03-09T09:00:00.000+03:00']);
    for (const [time, city] of [['2026-03-10T09:04:00.000+03:00', 'Sample City'], ['2026-03-10T09:01:30.000+03:00', 'Sample City'],
      ['2026-03-10T09:01:00.000+03:00', 'Other City'], ['2026-03-10T09:01:00.000+00:00', 'Sample City']] as const) {
      const list = body[0]!.trackingItem.trackingHistoryItemList;
      list[2] = { ...row(33, 1, 'Released from Russia', time), cityName: city };
      expect(parseRussianPost(body, NUMBER).events, `${time} ${city}`).toHaveLength(4);
    }
    // Only the export is copied so: two sortings in one city, the first on a whole minute, are both scans.
    const sortings = fixture(); Object.assign(sortings[0]!.trackingItem, { globalStatus: 'IN_PROGRESS', trackingHistoryItemList: [
      row(8, 0, 'Sorting', '2026-03-10T12:01:30.000+03:00'), row(8, 2, 'Arrived at the sorting center', '2026-03-10T11:40:12.000+03:00'),
      row(8, 0, 'Sorting', '2026-03-10T09:01:00.000+03:00')] });
    expect(parseRussianPost(sortings, NUMBER).events!.map(event => event.time)).toEqual([
      '2026-03-10T12:01:30.000+03:00', '2026-03-10T11:40:12.000+03:00', '2026-03-10T09:01:00.000+03:00']);
  });

  it('leaves out a city the feed gives as a number alone, and lets the scan take over the row stored with it', () => {
    const body = fixture(); Object.assign(body[0]!.trackingItem, { globalStatus: 'IN_PROGRESS', trackingHistoryItemList: [
      { ...row(8, 4, 'Departed from local distribution center', '2026-03-10T12:01:13.000+03:00'), cityName: '63' },
      { ...row(8, 3, 'Arrived at the local distribution center', '2026-03-10T09:01:00.000+03:00'), cityName: 'Sample City 2' }] });
    expect(parseRussianPost(body, NUMBER).events!.map(event => event.location)).toEqual(['Russia', 'Sample City 2, 000000, Russia']);
    expect(russianPostPlace('63, Russia')).toBe('Russia');
    for (const location of ['Sample City, Russia', 'Sample City 2, Russia', 'Russia', '63']) expect(russianPostPlace(location)).toBe(location);
    const policy = sameInstantIdentityPolicy('russian-post', { supportsScanMatching: true })!;
    const stored = { stage: 'in_transit', description: 'Departed from local distribution center', location: '63, Russia', providerCode: '8.4' };
    expect(policy.matches!({ ...stored, location: 'Russia' }, stored)).toBe(true);
    expect(policy.matches!({ ...stored, location: 'Russia' }, { ...stored, location: 'Sample City, Russia' })).toBe(false);
    expect(policy.matches!({ ...stored, location: 'Russia', description: 'Sorting' }, stored)).toBe(false);
  });

  it('reads every acceptance attribute of operation type 1 as the acceptance', () => {
    for (const code of ['1.1', '1.8', '1.11']) {
      expect(statusMapAnswer({ carrier: 'russian-post', providerCode: code, description: 'Упрощенный предоплаченный' }), code).toEqual({ kind: 'mapped', stage: 'accepted' });
    }
    expect(statusMapAnswer({ carrier: 'russian-post', providerCode: '10.0', description: 'Example' })).toEqual({ kind: 'mapped', stage: 'in_transit' });
  });

  it('reads "Direct mail is registered", told after the acceptance, as transit', () => {
    expect(statusMapAnswer({ carrier: 'russian-post', providerCode: '20.0', description: 'Direct mail is registered' })).toEqual({ kind: 'mapped', stage: 'in_transit' });
  });

  it('reads the sorting under attribute 8.83, written before the acceptance, with it', () => {
    expect(statusMapAnswer({ carrier: 'russian-post', providerCode: '8.83', description: 'Sorting' })).toEqual({ kind: 'mapped', stage: 'accepted' });
    expect(statusMapAnswer({ carrier: 'russian-post', providerCode: '8.0', description: 'Sorting' })).toEqual({ kind: 'mapped', stage: 'in_transit' });
  });

  it('reads hybrid mail and the hand-over to the sender, and lets the permitted hand-over (8.52) move nothing', () => {
    for (const code of ['8.17', '8.30', '8.31']) {
      expect(statusMapAnswer({ carrier: 'russian-post', providerCode: code, description: 'Hybrid Mail Center' }), code).toEqual({ kind: 'mapped', stage: 'in_transit' });
    }
    expect(statusMapAnswer({ carrier: 'russian-post', providerCode: '2.7', description: 'Delivered to the sender' })).toEqual({ kind: 'mapped', stage: 'returned' });
    expect(statusMapAnswer({ carrier: 'russian-post', providerCode: '8.52', description: 'Вручение разрешено' })).toMatchObject({ kind: 'intentional_gap' });
    const body = fixture(); Object.assign(body[0]!.trackingItem, { globalStatus: 'RETURNED', isReturned: true,
      trackingHistoryItemList: [row(2, 7, 'Delivered to the sender', '2026-03-14T10:00:00.000+03:00'), row(3, 1, 'Returned to the sender', '2026-03-12T12:00:00.000+03:00'),
        row(8, 2, 'Available for pickup at the Post Office', '2026-03-10T09:41:00.000+03:00'), row(8, 52, 'Вручение разрешено', '2026-03-10T09:40:00.000+03:00'),
        row(8, 3, 'Arrived at the local distribution center', '2026-03-10T06:00:00.000+03:00')] });
    const read = parseRussianPost(body, NUMBER);
    expect(read).toMatchObject({ current_stage: 'returned', current_stage_source: 'carrier_map' });
    expect(read.delivered_at).toBeUndefined();
    expect(read.events!.at(-2)).toMatchObject({ provider_code: '8.52', description: 'Handover permitted', stage: 'in_transit', stage_source: 'none' });
    // After the item waits at the office, the permitted hand-over leaves it waiting there.
    body[0]!.trackingItem.trackingHistoryItemList = [row(8, 52, 'Вручение разрешено', '2026-03-10T09:42:00.000+03:00'),
      row(8, 2, 'Available for pickup at the Post Office', '2026-03-10T09:41:00.000+03:00')];
    Object.assign(body[0]!.trackingItem, { globalStatus: 'IN_PROGRESS', isReturned: false,
      lastDayInOps: '09.04.2026', endStorageDate: '2026-04-09T21:00:00.000+00:00' });
    expect(parseRussianPost(body, NUMBER)).toMatchObject({ current_stage: 'ready_for_pickup', current_stage_source: 'carrier_map',
      last_status_text: 'Handover permitted', pickup_deadline: '2026-04-09' });
    // So do the notice to the addressee sent and delivered (8.24, 8.25), minutes before the hand-over.
    body[0]!.trackingItem.trackingHistoryItemList = [row(8, 25, 'Delivery receipt is handed', '2026-03-10T09:44:00.000+03:00'),
      row(8, 24, 'Delivery receipt is sent', '2026-03-10T09:43:00.000+03:00'), row(8, 2, 'Available for pickup at the Post Office', '2026-03-10T09:41:00.000+03:00')];
    expect(parseRussianPost(body, NUMBER)).toMatchObject({ current_stage: 'ready_for_pickup', current_stage_source: 'carrier_map',
      events: [expect.objectContaining({ stage: 'ready_for_pickup', stage_source: 'none' }), expect.objectContaining({ stage: 'ready_for_pickup', stage_source: 'none' }),
        expect.objectContaining({ stage: 'ready_for_pickup', stage_source: 'carrier_map' })] });
    for (const code of ['8.24', '8.25']) expect(statusMapAnswer({ carrier: 'russian-post', providerCode: code, description: 'Delivery receipt' }), code).toMatchObject({ kind: 'intentional_gap' });
  });

  it('keeps an item a courier will bring on its way, with its delivery slot no movement', () => {
    const body = fixture(); Object.assign(body[0]!.trackingItem, { globalStatus: 'IN_PROGRESS', trackingHistoryItemList: [
      row(53, 1, 'Назначен интервал доставки при поступлении в место вручения', '2026-03-10T09:41:00.000+03:00'),
      row(8, 2, 'Delivered to the courier', '2026-03-10T09:40:00.000+03:00')] });
    expect(parseRussianPost(body, NUMBER)).toMatchObject({ current_stage: 'in_transit', current_stage_source: 'carrier_map', events: [
      { description: 'Delivery slot set on arrival at the place of delivery', provider_code: '53.1', stage: 'in_transit', stage_source: 'none' },
      { description: 'Delivered to the courier', provider_code: '8.2', stage: 'in_transit', stage_source: 'carrier_map' }] });
    const answer = (providerCode: string, description: string) => statusMapAnswer({ carrier: 'russian-post', providerCode, description });
    expect(answer('8.2', 'Available for pickup at the Post Office')).toEqual({ kind: 'mapped', stage: 'ready_for_pickup' });
    for (const code of ['53.1', '53.2', '53.3', '54.1', '54.2', '55.1', '55.6']) expect(answer(code, 'Интервал доставки'), code).toMatchObject({ kind: 'intentional_gap' });
  });

  it('reads the delivery to the addressee (2.1) as the delivery, with the leg before it', () => {
    const body = fixture();
    body[0]!.trackingItem.trackingHistoryItemList = [row(2, 1, 'Delivered to the addressee'), row(8, 18, 'Forwarded to the postman', '2026-03-12T09:41:17.000+07:00')];
    expect(parseRussianPost(body, NUMBER)).toMatchObject({ current_stage: 'delivered', current_stage_source: 'carrier_map' });
    expect(statusMapAnswer({ carrier: 'russian-post', providerCode: '2.1', description: 'Delivered to the addressee' })).toMatchObject({ kind: 'intentional_gap' });
  });

  it('shows English for the acceptance labels the English feed gives in Russian', () => {
    for (const [code, russian, english] of [[7, 'Упрощенный предзаполненный', 'Simplified acceptance, pre-filled'], [8, 'Упрощенный предоплаченный', 'Simplified acceptance, prepaid']] as const) {
      const body = fixture(); Object.assign(body[0]!.trackingItem, { globalStatus: 'IN_PROGRESS',
        trackingHistoryItemList: [row(8, 0, 'Sorting', '2026-03-11T09:00:00.000+03:00'), row(1, code, russian, '2026-03-10T12:00:00.000+03:00')] });
      const accepted = parseRussianPost(body, NUMBER).events!.at(-1)!;
      expect(accepted, russian).toMatchObject({ description: english, provider_code: `1.${code}`, stage: 'accepted', stage_source: 'carrier_map' });
      expect(russianPostEnglish(russian)).toBe(english);
      for (const description of [russian, english]) {
        expect(statusMapAnswer({ carrier: 'russian-post', providerCode: `1.${code}`, description })).toEqual({ kind: 'mapped', stage: 'accepted' });
      }
    }
    expect(russianPostEnglish('Arrived at the Post office')).toBeUndefined();
  });

  it('ends the way back where the item goes to the store for unclaimed mail, and keeps it a problem', () => {
    const body = fixture();
    const history = [row(7, 2, 'Unclaimed', '2026-03-13T13:20:00.000+03:00'), row(23, 2, 'Accepted for temporary storage', '2026-03-13T13:10:00.000+03:00'),
      row(8, 20, 'Departed from the place of return or redelivery', '2026-03-12T08:00:00.000+03:00'), row(4, 5, 'Handed over for temporary storage', '2026-03-10T12:00:04.000+03:00'),
      row(3, 1, 'Returned to the sender', '2026-03-10T12:00:00.000+03:00')];
    Object.assign(body[0]!.trackingItem, { globalStatus: 'RETURNED', isReturned: true, trackingHistoryItemList: history });
    const read = () => withReturnStates(parseRussianPost(body, NUMBER));
    expect(read()).toMatchObject({ status: 'exception', current_stage: 'exception' });
    expect(read().events!.map((event) => [event.stage, event.return_state])).toEqual([['exception', undefined], ['exception', undefined],
      ['exception', undefined], ['exception', 'called_off'], ['exception', 'under_way']]);
    // A return started again from the store goes to the sender.
    history.unshift(row(8, 4, 'Departed from local distribution center', '2026-03-15T09:00:00.000+03:00'), row(3, 1, 'Returned to the sender', '2026-03-14T09:00:00.000+03:00'));
    expect(read().events!.slice(0, 2).map((event) => [event.stage, event.return_state])).toEqual(Array(2).fill(['exception', 'under_way']));
    // Storage without a return before it says nothing of one, whichever attribute its operations carry.
    Object.assign(body[0]!.trackingItem, { globalStatus: 'IN_PROGRESS', isReturned: false, trackingHistoryItemList: [row(23, 2, 'Accepted for temporary storage')] });
    expect(read().events![0]).not.toHaveProperty('return_state');
    for (const code of ['4.5', '7.2', '23.0', '23.2']) {
      expect(statusMapAnswer({ carrier: 'russian-post', providerCode: code, description: 'Accepted for temporary storage' }), code).toEqual({ kind: 'mapped', stage: 'exception' });
    }
  });

  it('reads the moves, the round and the wait after a return operation as the way back to the sender', () => {
    const body = fixture(); Object.assign(body[0]!.trackingItem, { globalStatus: 'RETURNED', isReturned: true,
      trackingHistoryItemList: [row(8, 4, 'Departed from local distribution center'), row(3, 1, 'Returned to the sender', '2026-03-10T12:00:00.000+03:00')] });
    const moving = parseRussianPost(body, NUMBER);
    expect(moving).toMatchObject({ status: 'exception', current_stage: 'exception', last_status_text: 'Departed from local distribution center' });
    expect(moving.events![1]!.stage).toBe('exception');
    expect(moving.delivered_at).toBeUndefined();
    // The last day at the office it waits at for the sender is not the recipient's pickup deadline.
    Object.assign(body[0]!.trackingItem, { lastDayInOps: '12.04.2026' });
    body[0]!.trackingItem.trackingHistoryItemList.unshift(row(8, 18, 'Forwarded to the postman', '2026-03-13T09:10:00.000+03:00'),
      row(8, 2, 'Ready for pickup at delivery place', '2026-03-13T09:00:00.000+03:00'));
    const waiting = parseRussianPost(body, NUMBER);
    expect(waiting).toMatchObject({ status: 'exception', current_stage: 'exception' });
    expect(waiting).not.toHaveProperty('pickup_deadline');
    expect(waiting.events!.map((event) => [event.stage, event.return_state])).toEqual(Array(4).fill(['exception', 'under_way']));
    body[0]!.trackingItem.trackingHistoryItemList.unshift(row(2, 25, 'Delivered', '2026-03-13T10:00:00.000+03:00'));
    expect(parseRussianPost(body, NUMBER)).toMatchObject({ status: 'exception', current_stage: 'returned' });
    expect(parseRussianPost(body, NUMBER).delivered_at).toBeUndefined();
    // An item forwarded to its right address (type 4) still goes to the addressee.
    body[0]!.trackingItem.trackingHistoryItemList = [row(8, 2, 'Available for pickup at the Post Office', '2026-03-12T09:00:00.000+03:00'),
      row(8, 20, 'Departed from the place of return or redelivery', '2026-03-11T12:00:00.000+03:00'), row(4, 3, 'Forwarded to the correct address', '2026-03-10T12:00:00.000+03:00')];
    Object.assign(body[0]!.trackingItem, { globalStatus: 'IN_PROGRESS', isReturned: false });
    expect(parseRussianPost(body, NUMBER).events!.map((event) => event.stage)).toEqual(['ready_for_pickup', 'in_transit', 'in_transit']);
  });

  it('keeps a delivery while only sorting or transport follows it, and lets a return or a notice after it move the stage', () => {
    const body = fixture();
    body[0]!.trackingItem.trackingHistoryItemList = [row(8, 1, 'Sorting', '2026-03-24T03:10:00.000+03:00'),
      row(2, 1, 'Delivered to the addressee', '2026-03-13T10:00:00.000+03:00'), row(8, 2, 'Arrived at the Post office', '2026-03-12T09:41:17.000+03:00')];
    expect(parseRussianPost(body, NUMBER)).toMatchObject({ status: 'delivered', current_stage: 'delivered', current_stage_source: 'carrier_map',
      last_status_text: 'Delivered to the addressee', last_update: '2026-03-24T03:10:00.000+03:00', delivered_at: '2026-03-13T10:00:00.000+03:00' });
    expect(parseRussianPost(body, NUMBER).events![0]).toMatchObject({ provider_code: '8.1', stage: 'in_transit' });
    // A scan after the delivery that is not sorting or transport is the stage again.
    body[0]!.trackingItem.trackingHistoryItemList.unshift(row(8, 2, 'Arrived at the Post office', '2026-03-25T09:00:00.000+03:00'));
    expect(parseRussianPost(body, NUMBER)).toMatchObject({ current_stage: 'ready_for_pickup' });
    expect(parseRussianPost(body, NUMBER).delivered_at).toBeUndefined();
    body[0]!.trackingItem.trackingHistoryItemList.splice(0, 1, row(3, 1, 'Returned to the sender', '2026-03-25T09:00:00.000+03:00'));
    expect(parseRussianPost(body, NUMBER).status).not.toBe('delivered');
  });

  it('reads the hand-over at the post office after the item waited there (2.32) as its delivery, as the other deliveries', () => {
    const body = fixture();
    body[0]!.trackingItem.trackingHistoryItemList = [row(2, 32, 'Delivered', '2026-03-13T10:00:00.000+03:00'),
      row(8, 2, 'Arrived at the Post office', '2026-03-12T09:41:17.000+03:00')];
    expect(parseRussianPost(body, NUMBER)).toMatchObject({ status: 'delivered', current_stage: 'delivered', current_stage_source: 'carrier_map',
      delivered_at: '2026-03-13T10:00:00.000+03:00' });
    expect(statusMapAnswer({ carrier: 'russian-post', providerCode: '2.32', description: 'Delivered' })).toMatchObject({ kind: 'intentional_gap' });
  });

  it('validates event types and offset clocks without reading planned events or summary clocks', () => {
    for (const patch of [{ operationType: '2' }, { operationAttr: {} }, { humanStatus: {} }, { date: '2026-02-30T12:00:00+07:00' }, { date: '2026-03-12T16:58:40' }, { date: '2026-03-12T16:58:40+99:00' }]) {
      const data = fixture(); Object.assign(data[0]!.trackingItem.trackingHistoryItemList[0]!, patch);
      expect(() => parseRussianPost(data, NUMBER)).toThrow(expect.objectContaining({ kind: 'schema' }));
    }
    const data = fixture(); data[0]!.trackingItem.trackingHistoryItemList = [row(8, 4, 'Departed from local distribution center')];
    expect(parseRussianPost(data, NUMBER)).toMatchObject({ current_stage: 'in_transit', last_update: '2026-03-12T16:58:40.000+07:00' });
    for (const raw of ['123', NUMBER.slice(0, -1) + (Number(NUMBER.at(-1)) + 1) % 10, 'ZZ000000015RU']) expect(() => russianPostNumber(raw)).toThrow();
    expect(russianPostNumber('zz000000014ru')).toBe('ZZ000000014RU');
  });

  it.each([[417, 'challenge'], [403, 'challenge'], [404, 'transport'], [429, 'rate_limited'], [500, 'indeterminate']] as const)('preserves HTTP %i as %s', async (status, kind) => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(new Response('', { status }));
    await expect(carrier(fetcher).track({ number: NUMBER })).rejects.toMatchObject({ kind });
    expect(fetcher).toHaveBeenCalledTimes(1);
  });

  it('reads the weight, the destination country and the day it expects to deliver while the reply lets it show', () => {
    const body = (trip: object, rows = [row(8, 4, 'Departed from local distribution center', '2026-12-22T07:19:36.001+03:00')], name = 'Russia') => {
      const payload = fixture();
      Object.assign(payload[0]!.trackingItem, { globalStatus: 'IN_PROGRESS', weight: 1992, destinationCountryName: name, trackingHistoryItemList: rows, shipmentTripInfo: trip });
      return parseRussianPost(payload, NUMBER);
    };
    // The date is the acceptance's moment and a count of days, so only its day is kept.
    const trip = { expectedDeliveryDays: 13, startDeliveryDate: '2026-12-16T14:56:46.000+03:00', expectedDeliveryDate: '2026-12-29T14:56:46.000+03:00', expectedDeliveryDateAvailable: true };
    expect(body(trip)).toMatchObject({ current_stage: 'in_transit', expected_delivery: '2026-12-29', weight_kg: 1.992, destination_country: 'RU' });
    expect(body({ ...trip, expectedDeliveryDateAvailable: false }).expected_delivery).toBeNull();
    expect(body({ ...trip, expectedDeliveryDate: '2026-12-20T14:56:46.000+03:00' }).expected_delivery).toBeNull();
    expect(body({ ...trip, expectedDeliveryDate: null }).expected_delivery).toBeNull();
    expect(body(trip, [row()]).expected_delivery).toBeNull();
    // The postal union's name of a country.
    expect(body(trip, undefined, 'Moldova (Republic of)')).toMatchObject({ destination_country: 'MD' });
    for (const name of ['Congo (Democratic Republic of the)', 'China (Taiwan)', 'China (Hong Kong)']) {
      expect(['CG', 'CN']).not.toContain(body(trip, undefined, name).destination_country);
    }
    // On its way back, the day it was expected is over.
    expect(body(trip, [row(8, 4, 'Departed from local distribution center', '2026-12-22T07:19:36.001+03:00'),
      row(3, 1, 'Return to sender', '2026-12-21T07:19:36.001+03:00')]).expected_delivery).toBeNull();
  });

  it('keeps a delivery abroad beside an attempt logged in the same minute, and not one before a later attempt', () => {
    // Live shape: China's post logged both at once, and the reply marks the item as handed over.
    const read = (attempt: string) => {
      const body = fixture();
      Object.assign(body[0]!.trackingItem, { trackingHistoryItemList: [row(12, 10, 'Attempted Delivery', attempt), row(2, 0, 'Delivered', '2026-12-08T11:29:00.000+08:00')] });
      return parseRussianPost(body, NUMBER);
    };
    expect(read('2026-12-08T11:29:00.000+08:00')).toMatchObject({ status: 'delivered', current_stage: 'delivered', last_status_text: 'Delivered' });
    expect(read('2026-12-08T12:29:00.000+08:00')).toMatchObject({ current_stage: 'failed_attempt' });
  });

  it("reads the operation list's codes, whatever the page's one label for their type", () => {
    const stages = (rows: ReturnType<typeof row>[]) => {
      const body = fixture();
      Object.assign(body[0]!.trackingItem, { trackingHistoryItemList: rows });
      return parseRussianPost(body, NUMBER).events!.map(event => event.stage ?? null);
    };
    const at = '2026-12-08T11:29:00.000+03:00';
    // One label, "Attempted Delivery", for an absence, a refusal, a loss and a delivery put off as the addressee asked.
    for (const type of [12, 42]) {
      expect(stages([row(type, 1, 'Attempted Delivery', at), row(type, 6, 'Attempted Delivery', at), row(type, 28, 'Attempted Delivery', at), row(type, 2, 'Attempted Delivery', at)]))
        .toEqual(['failed_attempt', 'exception', 'exception', 'in_transit']);
    }
    // Lost; left in a parcel locker; released by customs with the payment due; the release refused.
    expect(stages([row(5, 1, 'Unknown label', at), row(8, 74, 'Unknown label', at), row(14, 13, 'Customs clearance', at), row(14, 4, 'Customs clearance', at)]))
      .toEqual(['exception', 'ready_for_pickup', 'in_transit', 'exception']);
    // By courier to the addressee, then to the sender against a code; a cancelled operation keeps the stage before it.
    expect(stages([row(2, 8, 'Delivered', at)])).toEqual(['delivered']);
    expect(stages([row(26, 2, 'Unknown label', at), row(2, 31, 'Delivered', at)])).toEqual(['returned', 'returned']);
    // No courier will bring it; refused release; an item missing.
    expect(stages([row(35, 3, 'Unknown label', at), row(8, 2, 'Available for pickup', at)])).toEqual(['ready_for_pickup', 'ready_for_pickup']);
    expect(stages([row(40, 3, 'Customs control', at), row(1027, 1, 'Unknown label', at)])).toEqual(['exception', 'exception']);
  });

  it('reads a refusal at the acceptance as a problem until the post takes the item', () => {
    const read = (rows: ReturnType<typeof row>[]) => {
      const body = fixture();
      Object.assign(body[0]!.trackingItem, { trackingHistoryItemList: rows });
      return parseRussianPost(body, NUMBER);
    };
    const assigned = row(28, 0, 'Tracking number assigned', '2026-12-07T10:00:00.000+03:00');
    const refused = row(44, 0, 'Acceptance is rejected', '2026-12-08T11:29:00.000+03:00');
    expect(read([refused, assigned])).toMatchObject({ current_stage: 'exception', last_status_text: 'Acceptance is rejected' });
    // Any reason but a barcode scanned already, which moves nothing.
    expect(read([row(44, 5, 'Acceptance is rejected', '2026-12-08T11:29:00.000+03:00'), assigned]).current_stage).toBe('exception');
    expect(read([row(44, 7, 'Acceptance is rejected', '2026-12-08T11:29:00.000+03:00'), assigned]).current_stage).toBe('registered');
    // Given back to its sender, or taken after all.
    expect(read([row(62, 0, 'Unknown label', '2026-12-08T12:00:00.000+03:00'), refused, assigned]).current_stage).toBe('returned');
    expect(read([row(1, 0, 'Accepted by post', '2026-12-09T09:00:00.000+03:00'), refused, assigned]).current_stage).toBe('accepted');
  });

  it('finds the code of an operation relayed by its name and its attribute', () => {
    for (const [wording, code] of [['Прием', '1.0'], ['Приём,Единичный', '1.?'], ['Обработка,Прибыло в место вручения', '8.2'], ['Обработка, Сортировка', '8.0'],
      ['Вручение,Вручение адресату', '2.1'], ['Таможенное оформление', '14.0'], ['Таможенное оформление,Выпущено таможней', '14.1'],
      ['Неудачная попытка вручения,Временное отсутствие адресата', '12.1'], ['Возврат,Отказ адресата', '3.?'],
      ['Сортировка', undefined], ['Unknown label', undefined], ['', undefined]] as const) {
      expect(russianPostOperation(wording), wording).toBe(code);
    }
  });

  it('honors cancellation before any request starts', async () => {
    const fetcher = vi.fn<typeof fetch>();
    await expect(new RussianPostTracker({ fetcher }).fetch(NUMBER, { signal: AbortSignal.abort() })).rejects.toThrow();
    expect(fetcher).not.toHaveBeenCalled();
  });
});
