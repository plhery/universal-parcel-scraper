import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { recognitionCandidates } from '../../core/catalog/recognition.js';
import { statusMapAnswer } from '../../core/catalog/statusMaps.js';
import { detectCarrierMatch, parseTrackingInput } from '../../core/detection/index.js';
import { RateLimitedError, SchemaError } from '../../core/errors/index.js';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { TrawlClient } from '../../core/transport/index.js';
import { DEFAULT_USER_AGENT } from '../../core/transport/userAgent.js';
import { createTracker } from '../../facade/index.js';
import { viewerText } from '../../testing/viewerText.js';
import { adapter, CDEK_ENDPOINT, CdekTracker } from './adapter.js';
import { parseCdek } from './parser.js';
import { CDEK_SITE_API, cdekSiteOrder, cdekSitePage, cdekSiteRequest, parseCdekSite } from './site.js';
import { cdekScan, cdekStage, statusMap } from './status.js';
import statuses from './statuses.json' with { type: 'json' };

const PICKUP = '99000000017';
const COURIER = '99000000025';
const ABSENT = '99999999998';
const ALIAS = 'ZZ900000005US';
const text = (name: string) => readFileSync(new URL(`./fixtures/${name}.json`, import.meta.url), 'utf8');
const fixture = (name: string): unknown => JSON.parse(text(name));
const reply = (body: string, status = 200, headers: Record<string, string> = { 'Content-Type': 'application/json' }) =>
  new Response(body, { status, headers });
const environment = (fetcher: typeof fetch) => ({ fetcher, recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null,
  userAgent: 'SyntheticHost/1.0' });
const carrier = (fetcher: typeof fetch) => adapter(environment(fetcher));

type Scan = { code: string; name: string; timestamp: string };
type City = { city: { name: string } | null; cityChangelist: Scan[] };
type Milestone = { code: string; name: string; future: boolean; timestamp: string | null; statuses: City[] | null };
type Reply = { type: string; orderNumber: string; data: Record<string, unknown> & { orderNumber: string; trackingDetails: Milestone[] } };
const edited = (name: string, change: (payload: Reply) => void): Reply => {
  const payload = fixture(name) as Reply;
  change(payload);
  return payload;
};
const rows = (result: ReturnType<typeof parseCdek>) =>
  result.events!.map(event => [event.time, event.provider_code, event.description, event.location, event.stage]);

describe('CDEK tracking adapter', () => {
  it('asks the order page’s tracking service once for the whole number, without a key or cookie, and records the step', async () => {
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async () => reply(text('pickup')));
    const recorder = { ...NOOP_RECORDER, step: vi.fn(), lookup: vi.fn() };
    await expect(new CdekTracker({ fetcher, recorder }).fetch(' 990-000 000 17 ', { budgetMs: 1000.5 }))
      .resolves.toMatchObject({ status: 'delivered' });
    expect(fetcher).toHaveBeenCalledTimes(1);
    const [url, init] = fetcher.mock.calls[0]!;
    expect(String(url)).toBe(`https://my.cdek.ru/api/lkfl/v3/tracing/trackInfoBeta/${PICKUP}`);
    expect(init).toMatchObject({ signal: expect.any(AbortSignal) });
    const headers = new Headers(init!.headers);
    expect(headers.get('user-agent')).toBe(DEFAULT_USER_AGENT);
    expect(headers.get('accept')).toBe('application/json');
    for (const name of ['cookie', 'authorization', 'content-type']) expect(headers.has(name), name).toBe(false);
    expect(init!.method ?? 'GET').toBe('GET');
    expect(recorder.step).toHaveBeenCalledWith(expect.objectContaining({ carrier: 'cdek', step: 'direct', outcome: 'ok' }));
    expect(recorder.lookup).toHaveBeenCalledTimes(1);
    // The host's User-Agent replaces the default.
    await carrier(fetcher).track({ number: PICKUP });
    expect(new Headers(fetcher.mock.calls[1]![1]!.headers).get('user-agent')).toBe('SyntheticHost/1.0');
  });

  it('reads an order collected at a pickup point newest first, on UTC clocks, by city, with the recipient', () => {
    const result = parseCdek(fixture('pickup'), PICKUP);
    expect(result).toMatchObject({ status: 'delivered', current_stage: 'delivered', current_stage_source: 'carrier_map',
      last_status_text: 'Вручён', last_update: '2026-05-07T15:20:30Z', delivered_at: '2026-05-07T15:20:30Z', expected_delivery: null,
      receiver_name: 'Иван П.', receiver_address: 'Образцово, ул. Вымышленная, 7' });
    expect(rows(result)).toEqual([
      ['2026-05-07T15:20:30Z', 'DELIVERED', 'Вручён', undefined, 'delivered'],
      ['2026-05-06T11:22:33.444Z', 'READY_FOR_PICK_UP', 'Поступил. Заберите заказ', 'Образцово', 'ready_for_pickup'],
      ['2026-05-06T08:00:00Z', 'SENT_TO_PICK_UP_POINT', 'Отправлен в пункт выдачи', 'Образцово', 'in_transit'],
      ['2026-05-06T04:05:06.789Z', 'ACCEPTED_AT_SORTING_CENTER', 'Прибыл в сортировочный центр', 'Образцово', 'in_transit'],
      ['2026-05-05T01:02:03.004Z', 'SENT_TO_NEXT_CITY', 'Отправлено в г. Образцово', 'Примерск', 'in_transit'],
      ['2026-05-04T16:45:10Z', 'ACCEPTED_AT_SORTING_CENTER', 'Прибыл в сортировочный центр', 'Примерск', 'in_transit'],
      ['2026-05-04T15:30:00.250Z', 'SENT_TO_SORTING_CENTER', 'Отправлен в сортировочный центр', 'Примерск', 'in_transit'],
      ['2026-05-04T12:00:00.500Z', 'ACCEPTED_FOR_DELIVERY', 'Принят на доставку', 'Примерск', 'accepted'],
      ['2026-05-04T09:10:11.123Z', 'CREATED', 'Создан', undefined, 'registered'],
    ]);
    expect(result.canonical_tracking_number).toBeUndefined();
    expect(result.pickup_point).toBe('Образцово, на Вымышленной\nОбразцово, ул. Вымышленная, 7');
    expect(parseCdek(fixture('courier'), COURIER).pickup_point).toBeUndefined();
    for (const [name, number] of [['pickup', PICKUP], ['courier', COURIER]] as const) {
      const serialized = JSON.stringify(parseCdek(fixture(name), number));
      for (const hidden of ['Условн', 'Черов', '+7000', '50.12', 'OBR99', 'Пункт выдачи',
        'Заказ доставлен', '2026-05-09', '2026-05-14', '2026-06-05T11:00']) {
        expect(serialized, `${name} ${hidden}`).not.toContain(hidden);
      }
    }
  });

  it('leaves out milestones the order has not reached, and reads a courier’s attempts', () => {
    const result = parseCdek(fixture('courier'), COURIER);
    expect(result).toMatchObject({ status: 'out_for_delivery', current_stage: 'out_for_delivery', last_status_text: 'Выдан курьеру',
      last_update: '2026-06-05T06:10:00.123Z', receiver_name: 'Мария С.', receiver_address: 'Тестоград, ул. Придуманная, 3, кв. 5' });
    expect(result.delivered_at).toBeUndefined();
    expect(result.pickup_code).toBeUndefined();
    expect(rows(result).map(row => [row[1], row[3], row[4]])).toEqual([
      ['PICKED_UP_BY_COURIER', 'Тестоград', 'out_for_delivery'], ['COURIER_DELIVERY_FAILED', 'Тестоград', 'failed_attempt'],
      ['PICKED_UP_BY_COURIER', 'Тестоград', 'out_for_delivery'], ['ACCEPTED_AT_COURIER_POINT', 'Тестоград', 'in_transit'],
      ['SENT_TO_COURIER_POINT', 'Тестоград', 'in_transit'], ['ACCEPTED_AT_SORTING_CENTER', 'Тестоград', 'in_transit'],
      ['SENT_TO_NEXT_CITY', 'Пробное', 'in_transit'], ['ACCEPTED_FOR_DELIVERY', 'Пробное', 'accepted'],
      ['COURIER_DELIVERY_COMPLETED', undefined, 'accepted'], ['COURIER_APPOINTED', undefined, 'registered'], ['CREATED', undefined, 'registered'],
    ]);
    // The milestone a courier's order starts with holds its own scan; it is not repeated.
    expect(result.events!.filter(event => event.provider_code === 'CREATED')).toHaveLength(1);
  });

  it('expects the order in the slot agreed for its courier, else on its tariff’s day, while it is on its way', () => {
    const estimate = (name: string, number: string, change: Record<string, unknown>) =>
      parseCdek(edited(name, payload => { Object.assign(payload.data, change); }), number);
    expect(parseCdek(fixture('courier'), COURIER).expected_delivery).toBe('2026-06-05 10:00–14:00');
    expect(estimate('courier', COURIER, { agreedCourierStartTime: null }).expected_delivery).toBe('2026-06-05');
    expect(estimate('courier', COURIER, { agreedCourierDate: '06.06.2026', agreedCourierStartTime: null, agreedCourierEndTime: null, tariffDateEnd: '2026-06-05' })
      .expected_delivery).toBe('2026-06-06');
    expect(estimate('courier', COURIER, { agreedCourierDate: '2026-06-05' }).expected_delivery).toBe('2026-06-05 10:00–14:00');
    expect(estimate('courier', COURIER, { agreedCourierDate: null }).expected_delivery).toBeNull();
    expect(estimate('courier', COURIER, { agreedCourierDate: null, tariffDateEnd: '2026-06-06' }).expected_delivery).toBe('2026-06-06');
    expect(estimate('courier', COURIER, { agreedCourierDate: null, tariffDateEnd: '2026-06-06T00:00:00Z' }).expected_delivery).toBe('2026-06-06');
    // Past its hours the slot is its day alone, and after a failed visit only a later day is ahead.
    expect(estimate('courier', COURIER, { agreedCourierStartTime: '07:00', agreedCourierEndTime: '08:00' }).expected_delivery).toBe('2026-06-05');
    // The day of the round of 4 June, which failed, is not told again on the next one; a tariff's day ahead is.
    expect(estimate('courier', COURIER, { agreedCourierDate: '2026-06-04', tariffDateEnd: '2026-06-03' }).expected_delivery).toBeNull();
    expect(estimate('courier', COURIER, { agreedCourierDate: '2026-06-04', tariffDateEnd: '2026-06-08' }).expected_delivery).toBe('2026-06-08');
    expect(estimate('courier', COURIER, { agreedCourierDate: null, tariffDateEnd: '2026-06-03' }).expected_delivery).toBeNull();
    const failed = (agreedCourierDate: string) => parseCdek(edited('courier', payload => {
      Object.assign(payload.data, { agreedCourierDate });
      const rows = payload.data.trackingDetails.flatMap(({ statuses }) => (statuses ?? []).flatMap(({ cityChangelist }) => cityChangelist));
      rows.find(({ timestamp }) => timestamp.startsWith('2026-06-05T06:10'))!.code = 'COURIER_DELIVERY_FAILED';
    }), COURIER);
    expect(failed('2026-06-05')).toMatchObject({ current_stage: 'failed_attempt', expected_delivery: null });
    expect(failed('2026-06-06').expected_delivery).toBe('2026-06-06 10:00–14:00');
    // The day of a failed visit stays over until another round goes out on it.
    const back = (code: string) => parseCdek(edited('courier', payload => {
      payload.data.trackingDetails.flatMap(({ statuses }) => (statuses ?? []).flatMap(({ cityChangelist }) => cityChangelist))
        .find(({ timestamp }) => timestamp.startsWith('2026-06-05T06:10'))!.code = 'COURIER_DELIVERY_FAILED';
      payload.data.trackingDetails[2]!.statuses![0]!.cityChangelist.push({ code, name: 'Synthetic scan', timestamp: '2026-06-05T09:10:00.000Z' });
    }), COURIER).expected_delivery;
    expect(back('ACCEPTED_AT_COURIER_POINT')).toBeNull();
    expect(back('PICKED_UP_BY_COURIER')).toBe('2026-06-05 10:00–14:00');
    // Without an office the day is the city's of the newest scan: 09:10 in Moscow is past the slot in Vladivostok.
    const east = parseCdek(edited('courier', payload => {
      Object.assign(payload.data.trackingDetails[2]!.statuses![0]!.city!, { timezoneOffset: '+10:00' });
    }), COURIER);
    expect(east.expected_delivery).toBe('2026-06-05');
    const waiting = parseCdek(edited('pickup', payload => { payload.data.trackingDetails.at(-1)!.timestamp = null; }), PICKUP);
    expect(waiting).toMatchObject({ current_stage: 'ready_for_pickup', expected_delivery: null });
  });

  it('reads an order that ended without reaching its recipient as an exception', () => {
    const result = parseCdek(edited('pickup', payload => {
      Object.assign(payload.data.trackingDetails.at(-1)!, { code: 'NOT_DELIVERED', name: 'Не вручён' });
    }), PICKUP);
    expect(result).toMatchObject({ status: 'exception', current_stage: 'exception', last_status_text: 'Не вручён' });
    expect(result.delivered_at).toBeUndefined();
    expect(result).not.toHaveProperty('return_state');
    const partly = parseCdek(edited('pickup', payload => { payload.data.trackingDetails.at(-1)!.code = 'PARTIALLY_DELIVERED'; }), PICKUP);
    expect(partly).toMatchObject({ status: 'delivered', delivered_at: '2026-05-07T15:20:30Z' });
  });

  it('reads an undelivered order with the note of its return as on its way back, and no other', () => {
    const notes = [{ code: 'RETURN_ORDER_CREATED', name: 'Оформлен возврат заказа отправителю 10000000009' }];
    const undelivered = { code: 'NOT_DELIVERED', name: 'Не вручён' };
    const noted = (change: Record<string, unknown>, given: unknown) => parseCdek(edited('pickup', payload => {
      Object.assign(payload.data.trackingDetails.at(-1)!, change);
      Object.assign(payload.data, { notes: given });
    }), PICKUP);
    expect(noted(undelivered, notes)).toMatchObject({ current_stage: 'exception', return_state: 'under_way' });
    expect(noted({}, notes)).not.toHaveProperty('return_state');
    for (const other of [[], null, [{ code: 'OTHER', name: 'Прочее' }], ['x']]) expect(noted(undelivered, other)).not.toHaveProperty('return_state');
  });

  it('orders scans by clock, keeps equal clocks in the reply’s order and drops repeated rows', () => {
    const result = parseCdek(fixture('pickup'), PICKUP);
    const repeated = edited('pickup', payload => {
      const scans = payload.data.trackingDetails[1]!.statuses![1]!.cityChangelist;
      scans.push({ ...scans[0]! });
    });
    expect(parseCdek(repeated, PICKUP).events).toEqual(result.events);
    const tied = edited('pickup', payload => {
      const scans = payload.data.trackingDetails[1]!.statuses![1]!.cityChangelist;
      scans[1]!.timestamp = scans[0]!.timestamp;
    });
    expect(parseCdek(tied, PICKUP).events!.slice(2, 4).map(event => event.provider_code))
      .toEqual(['SENT_TO_PICK_UP_POINT', 'ACCEPTED_AT_SORTING_CENTER']);
    // A milestone without a clock is not an event.
    const unclocked = edited('pickup', payload => { payload.data.trackingDetails.at(-1)!.timestamp = null; });
    expect(parseCdek(unclocked, PICKUP)).toMatchObject({ current_stage: 'ready_for_pickup' });
  });

  it('gives the pickup code until the order is handed over or ends, to its recipient alone', () => {
    const waiting = parseCdek(edited('pickup', payload => { payload.data.trackingDetails.at(-1)!.timestamp = null; }), PICKUP);
    expect(waiting).toMatchObject({ current_stage: 'ready_for_pickup', pickup_code: '4321' });
    expect(viewerText(waiting)).not.toMatch(/4321|Иван/);
    for (const code of ['DELIVERED', 'NOT_DELIVERED']) {
      expect(parseCdek(edited('pickup', payload => { payload.data.trackingDetails.at(-1)!.code = code; }), PICKUP), code).not.toHaveProperty('pickup_code');
    }
  });

  it('reads the last day to collect on the office’s clock while the order waits', () => {
    const waiting = (storageDateEnd: string, timezone?: number) => parseCdek(edited('pickup', payload => {
      payload.data.trackingDetails.at(-1)!.timestamp = null;
      Object.assign(payload.data, { storageDateEnd });
      Object.assign(payload.data.receiverOffice as object, { timezone });
    }), PICKUP).pickup_deadline;
    // The end of 14 May in Moscow and in Samara.
    expect(waiting('2026-05-14T20:59:59.000000Z', 180)).toBe('2026-05-14');
    expect(waiting('2026-05-14T19:59:59.000000Z', 240)).toBe('2026-05-14');
    expect(waiting('2026-05-14T00:00:00Z')).toBe('2026-05-14');
    expect(waiting('2026-05-14T20:59:59Z')).toBeUndefined();
    expect(parseCdek(fixture('pickup'), PICKUP)).not.toHaveProperty('pickup_deadline');
  });

  it('tells when the office is open while the order waits there: its week, its holidays and its shorter days', () => {
    const DAY = { startTime: '09:30', stopTime: '19:30' };
    const OFFICE = { timezone: 180, countryIsoCode: 'RU', isWorkingSunday: false,
      worktimes: [...[1, 2, 3, 4, 5].map(day => ({ day, ...DAY })), { day: 6, startTime: '11:00', stopTime: '15:30' }],
      holidays: [{ dateBegin: '2026-05-01', dateEnd: '2026-05-01' }, { dateBegin: '2026-05-09', dateEnd: '2026-05-10' }],
      shorterDays: [{ dateBegin: '2026-05-08', dateEnd: '2026-05-08', timeBegin: '09:30:00', timeEnd: '14:00:00' }] };
    const at = (change: Record<string, unknown>, { city = {}, ended = false } = {}) => parseCdek(edited('pickup', payload => {
      if (!ended) payload.data.trackingDetails.at(-1)!.timestamp = null;
      Object.assign(payload.data.receiverOffice as object, OFFICE, change);
      for (const { statuses } of payload.data.trackingDetails) for (const row of statuses ?? []) if (row.city?.name === 'Образцово') Object.assign(row.city, city);
    }), PICKUP, new Date('2026-05-06T12:00:00Z'));
    const weekday = [['09:30', '19:30']];
    expect(at({}).pickup_hours).toEqual({ time_zone: 'Europe/Moscow', read_at: '2026-05-06T12:00:00Z',
      week: [weekday, weekday, weekday, weekday, weekday, [['11:00', '15:30']], []],
      days: { '2026-05-08': [['09:30', '14:00']], '2026-05-09': [], '2026-05-10': [] } });
    expect(at({}, { ended: true })).not.toHaveProperty('pickup_hours');
    // A locker open around the clock, a noon break, and a day the office says nothing about.
    expect(at({ worktimes: [{ day: 1, startTime: '00:00', stopTime: '23:59' }, { day: 2, startTime: '14:00', stopTime: '18:00' },
      { day: 2, startTime: '10:00', stopTime: '13:00' }], isWorkingSunday: true, holidays: null, shorterDays: [] }).pickup_hours)
      .toMatchObject({ week: [[['00:00', '24:00']], [['10:00', '13:00'], ['14:00', '18:00']], null, null, null, null, null] });
    // The clock is the office's city's, or its country's; not Moscow's by default.
    const east = { timezone: 'Asia/Barnaul', timezoneOffset: '+07:00' };
    expect(at({ timezone: 420 }, { city: east }).pickup_hours).toMatchObject({ time_zone: 'Asia/Barnaul' });
    expect(at({ timezone: 420 })).not.toHaveProperty('pickup_hours');
    expect(at({ countryIsoCode: 'BY' }, { city: { timezone: null } }).pickup_hours).toMatchObject({ time_zone: 'Europe/Minsk' });
    // Hours that can't be read whole are none, and cost neither the office nor the history.
    for (const odd of [{ worktimes: 'Пн-Вс' }, { worktimes: [7] }, { worktimes: [{ day: 8, ...DAY }] }, { worktimes: [{ day: 1, startTime: 930, stopTime: null }] },
      { worktimes: [] }, { holidays: {} }, { holidays: [{ dateBegin: '2026-05-32', dateEnd: null }] }, { holidays: [{ dateBegin: '2026-05-10', dateEnd: '2026-05-09' }] },
      { shorterDays: [{ dateBegin: '2026-05-08', dateEnd: '2026-05-08', timeBegin: '14:00', timeEnd: '09:30' }] },
      { shorterDays: [{ dateBegin: '2026-05-09', dateEnd: '2026-05-09', timeBegin: '09:30', timeEnd: '14:00' }] }]) {
      const result = at(odd);
      expect(result, JSON.stringify(odd)).not.toHaveProperty('pickup_hours');
      expect(result.pickup_point).toContain('на Вымышленной');
      expect(result.events).toHaveLength(8);
    }
  });

  it('names the country of the recipient’s office', () => {
    const to = (countryIsoCode?: string) => parseCdek(edited('pickup', payload => { Object.assign(payload.data.receiverOffice as object, { countryIsoCode }); }), PICKUP);
    expect(to('KZ').destination_country).toBe('KZ');
    expect(to()).not.toHaveProperty('destination_country');
  });

  it('keeps a code the map does not know visible without a stage', () => {
    const result = parseCdek(edited('pickup', payload => {
      Object.assign(payload.data.trackingDetails.at(-1)!, { code: 'SYNTHETIC_STATE', name: 'Синтетика' });
    }), PICKUP);
    expect(result).toMatchObject({ status: 'unknown', last_status_text: 'Синтетика' });
    expect(result.current_stage).toBeUndefined();
    expect(result.events![0]).toEqual({ time: '2026-05-07T15:20:30Z', description: 'Синтетика', provider_code: 'SYNTHETIC_STATE' });
  });

  it('binds the reply to the whole requested number, or names the order a linked number found', () => {
    expect(() => parseCdek(fixture('pickup'), COURIER)).toThrow(expect.objectContaining({ kind: 'schema' }));
    const linked = parseCdek(fixture('pickup'), ALIAS);
    expect(linked).toMatchObject({ canonical_tracking_number: PICKUP, current_stage: 'delivered' });
    expect(() => parseCdek(edited('pickup', payload => { payload.orderNumber = COURIER; }), PICKUP))
      .toThrow(expect.objectContaining({ kind: 'schema' }));
    expect(() => parseCdek(edited('pickup', payload => { payload.data.orderNumber = 'ZZ900000005US'; }), ALIAS))
      .toThrow(expect.objectContaining({ kind: 'schema' }));
    // Another service's number is shown on that service's tracking.
    expect(() => parseCdek(edited('pickup', payload => { payload.type = 'EXTERNAL'; }), PICKUP))
      .toThrow(expect.objectContaining({ kind: 'indeterminate' }));
  });

  it('rejects malformed histories, and an order without events', () => {
    for (const payload of [null, [], {}, fixture('not-found'), { type: 'CDEK', data: null },
      edited('pickup', reply => { delete (reply.data as Record<string, unknown>).orderNumber; }),
      edited('pickup', reply => { (reply.data as Record<string, unknown>).trackingDetails = {}; }),
      edited('pickup', reply => { reply.data.trackingDetails = Array.from({ length: 51 }, () => reply.data.trackingDetails[0]!); }),
      edited('pickup', reply => { reply.data.trackingDetails[1]!.statuses![0]!.cityChangelist[1]!.timestamp = '2026-05-04T15:30:00'; }),
      edited('pickup', reply => { reply.data.trackingDetails[1]!.statuses![0]!.cityChangelist[1]!.timestamp = '04.05.2026 15:30'; }),
      edited('pickup', reply => { reply.data.trackingDetails[1]!.statuses![0]!.cityChangelist[1]!.code = ''; }),
      edited('pickup', reply => { reply.data.trackingDetails[1]!.statuses![0]!.cityChangelist[1]!.code = 'SENT<b>'; }),
      edited('pickup', reply => { (reply.data.trackingDetails[1]!.statuses![0]! as { cityChangelist: unknown }).cityChangelist = null; }),
      edited('pickup', reply => { (reply.data.trackingDetails as unknown[])[1] = 'milestone'; })]) {
      expect(() => parseCdek(payload, PICKUP), JSON.stringify(payload)?.slice(0, 80)).toThrow(expect.objectContaining({ kind: 'schema' }));
    }
    const empty = edited('pickup', reply => { for (const milestone of reply.data.trackingDetails) milestone.future = true; });
    expect(() => parseCdek(empty, PICKUP)).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
  });

  it('reads only the service’s own notice as a missing order', async () => {
    const absent = vi.fn<typeof fetch>().mockImplementation(async () => reply(text('not-found'), 404));
    await expect(carrier(absent).track({ number: ABSENT })).rejects.toMatchObject({ kind: 'not_found' });
    await expect(carrier(absent).recognize!(ABSENT)).resolves.toEqual({ known: false });
    for (const body of ['{"message":"Not found","code":"route.missing"}', '<html><body>Not Found</body></html>', '']) {
      const fetcher = vi.fn<typeof fetch>().mockResolvedValue(reply(body, 404));
      await expect(carrier(fetcher).track({ number: ABSENT }), body).rejects.toMatchObject({ kind: 'transport' });
      expect(fetcher).toHaveBeenCalledTimes(1);
    }
  });

  it('keeps the service’s limits, its bot check and malformed replies apart from missing orders', async () => {
    const servicePipe = '<!DOCTYPE html><html><head></head><script src="https://servicepipe.tech/loaders/0.js"></script>'
      + '<body><div id="id_spinner"><js-challenge-loader></js-challenge-loader></div><div id="id_captcha_frame_div"></div></body></html>';
    for (const [body, status, kind] of [
      ['{"message":"Слишком много запросов","code":"tracing.tracking_limit_exceeded"}', 400, 'rate_limited'],
      ['{"message":"Попробуйте позже","code":"tracing.universal_tracking.try_again_later"}', 422, 'indeterminate'],
      ['{"message":"Слишком короткий номер","code":"tracing.local_validation_5_symbols"}', 422, 'invalid_input'],
      ['{"message":"Too many requests"}', 429, 'rate_limited'], ['<html><body>Too Many Requests</body></html>', 429, 'rate_limited'],
      ['{"message":"Forbidden"}', 403, 'challenge'], ['<html><head><title>403 Forbidden</title></head></html>', 403, 'challenge'],
      [servicePipe, 200, 'challenge'], ['{"message":"Bad request"}', 400, 'transport'],
      ['<html><body>Технические работы</body></html>', 200, 'schema'], ['{"items":[]}', 200, 'schema']] as const) {
      const fetcher = vi.fn<typeof fetch>().mockImplementation(async () => reply(body, status, { 'Content-Type': 'text/html' }));
      await expect(carrier(fetcher).track({ number: PICKUP }), body).rejects.toMatchObject({ kind });
      // A number the service refuses is not one it knows.
      if (kind === 'invalid_input') await expect(carrier(fetcher).recognize!(PICKUP), body).resolves.toEqual({ known: false });
      else await expect(carrier(fetcher).recognize!(PICKUP), body).rejects.toMatchObject({ kind });
      expect(fetcher).toHaveBeenCalledTimes(2);
    }
    const waited = vi.fn<typeof fetch>().mockResolvedValue(reply('{}', 429, { 'Retry-After': '30' }));
    await expect(carrier(waited).track({ number: PICKUP })).rejects.toMatchObject({ kind: 'rate_limited', retryAfterMs: 30_000 });
    const large = vi.fn<typeof fetch>().mockResolvedValue(new Response(new Uint8Array(600_000)));
    await expect(carrier(large).track({ number: PICKUP })).rejects.toThrow('unexpectedly large');
  });

  it.each([[401, 'challenge'], [500, 'indeterminate'], [503, 'maintenance']] as const)(
    'keeps HTTP %s as %s, without a retry', async (status, kind) => {
      const fetcher = vi.fn<typeof fetch>().mockImplementation(async () => reply('{"message":"Unauthenticated."}', status));
      await expect(carrier(fetcher).track({ number: PICKUP })).rejects.toMatchObject({ kind });
      await expect(carrier(fetcher).recognize!(PICKUP)).rejects.toMatchObject({ kind });
      expect(fetcher).toHaveBeenCalledTimes(2);
    });

  it('takes 5 to 40 letters and digits, as the app does, and nothing else, without a request', async () => {
    const fetcher = vi.fn<typeof fetch>();
    for (const number of ['1234', 'A'.repeat(41), 'ЗАКАЗ12345', '12345/6789']) {
      await expect(carrier(fetcher).track({ number }), number).rejects.toMatchObject({ kind: 'invalid_input' });
      await expect(carrier(fetcher).recognize!(number)).resolves.toEqual({ known: false });
    }
    expect(fetcher).not.toHaveBeenCalled();
    const linked = vi.fn<typeof fetch>().mockResolvedValue(reply(text('pickup')));
    await expect(carrier(linked).track({ number: ALIAS.toLowerCase() })).resolves.toMatchObject({ canonical_tracking_number: PICKUP });
    expect(String(linked.mock.calls[0]![0])).toBe(`${CDEK_ENDPOINT}${ALIAS}`);
  });

  it('recognizes a known order and the not-found notice, from plain HTTP', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValueOnce(reply(text('pickup'))).mockResolvedValueOnce(reply(text('not-found'), 404));
    await expect(carrier(fetcher).recognize!(PICKUP)).resolves.toMatchObject({ known: true, lastActivityAt: '2026-05-07T15:20:30.000Z' });
    await expect(carrier(fetcher).recognize!(ABSENT)).resolves.toEqual({ known: false });
    expect(fetcher).toHaveBeenCalledTimes(2);
  });

  it('tries once more after a failed connection, inside the caller’s budget', async () => {
    const flaky = vi.fn<typeof fetch>().mockRejectedValueOnce(new TypeError('fetch failed')).mockResolvedValueOnce(reply(text('pickup')));
    await expect(carrier(flaky).track({ number: PICKUP })).resolves.toMatchObject({ status: 'delivered' });
    expect(flaky).toHaveBeenCalledTimes(2);
    const immediate = vi.fn<typeof fetch>().mockResolvedValue(reply(text('pickup')));
    await expect(carrier(immediate).track({ number: PICKUP }, { signal: AbortSignal.abort(new Error('cancelled')) }))
      .rejects.toThrow('cancelled');
    await expect(carrier(immediate).track({ number: PICKUP }, { budgetMs: 0 })).rejects.toMatchObject({ kind: 'budget' });
    expect(immediate).not.toHaveBeenCalled();
    const slow = vi.fn<typeof fetch>((_input, init) => new Promise<Response>((_, reject) => {
      init?.signal?.addEventListener('abort', () => reject(init.signal!.reason), { once: true });
    }));
    await expect(carrier(slow).track({ number: PICKUP }, { budgetMs: 20.5 }))
      .rejects.toMatchObject({ kind: expect.stringMatching(/^(?:transport|budget)$/) });
    expect(slow.mock.calls.length).toBeLessThanOrEqual(2);
    expect(slow.mock.calls.every(([, init]) => init?.signal?.aborted)).toBe(true);
  });

  it('routes an order filed under CDEK to the adapter, and takes the order page’s and the site tracker’s links', async () => {
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async () => reply(text('pickup')));
    const answer = await createTracker({ fetcher, providers: [], env: {} }).track({ number: PICKUP, carrier: 'cdek' }, { budgetMs: 3000 });
    expect(answer).toMatchObject({ carrier: 'cdek', source: 'cdek', result: { current_stage: 'delivered' } });
    expect(fetcher.mock.calls.every(([url]) => String(url).startsWith(CDEK_ENDPOINT))).toBe(true);
    expect(parseTrackingInput(`https://my.cdek.ru/lkfl/order/${PICKUP}`)).toMatchObject({ trackingNumber: PICKUP, carrier: 'cdek', source: 'link' });
    for (const locale of ['ru', 'en']) {
      expect(parseTrackingInput(`https://www.cdek.ru/${locale}/tracking/?order_id=${PICKUP}`))
        .toMatchObject({ trackingNumber: PICKUP, carrier: 'cdek', source: 'link' });
    }
    expect(parseTrackingInput('https://www.cdek.ru/ru/tracking/?order_id=AK-000000009'))
      .toMatchObject({ trackingNumber: 'AK-000000009', carrier: 'cdek', source: 'link' });
    expect(parseTrackingInput(`https://www.cdek.ru/ru/offices/?order_id=${PICKUP}`)).not.toMatchObject({ carrier: 'cdek', source: 'link' });
  });
});

describe('CDEK site tracker through TRAWL', () => {
  // A made-up order in the layout of those CDEK handles in Kazakhstan.
  const KAZAKH = 'AK000000009';
  const ORDER = 'AK-000000009';
  const TRAWL = 'http://127.0.0.1:8191/scrape';
  type Site = { success: boolean; data: Record<string, unknown> & { orderNumber: string; statuses: Array<Record<string, unknown>>; status: Record<string, unknown> } };
  const site = (change: (payload: Site) => void = () => {}): Site => {
    const payload = fixture('site') as Site;
    change(payload);
    return payload;
  };
  const captured = (body: string | null, status = 200, extra: Record<string, unknown> = {}) => JSON.stringify({ url: cdekSitePage(ORDER),
    html: '<div>Отследить заказ</div>', tier: 3, statusCode: 200, userAgent: null, cookies: [],
    capturedResponses: [{ url: cdekSiteRequest(ORDER), status, headers: {}, body, base64Encoded: false, truncated: false, error: null, ...extra }] });
  // The app's service does not know the order; TRAWL's browser answers with the site's reply.
  const fetcherFor = (page: string, app = () => reply(text('not-found'), 404)) => vi.fn<typeof fetch>().mockImplementation(async (url) =>
    String(url) === TRAWL ? new Response(page) : app());
  const withTrawl = (fetcher: typeof fetch, recorder = NOOP_RECORDER) =>
    adapter({ ...environment(fetcher), recorder, trawl: new TrawlClient('http://127.0.0.1:8191', fetcher) });

  it('reads an order’s milestones, the scans in each by city with their day, and the recipient, leaving unreached milestones out', () => {
    const result = parseCdekSite(site(), ORDER);
    expect(result).toMatchObject({ status: 'out_for_delivery', current_stage: 'ready_for_pickup', last_status_text: 'Поступил. Заберите заказ',
      last_update: null, last_update_local: '2026-05-09', receiver_name: 'Иван П.', receiver_address: 'Образцово, ул. Вымышленная, 7',
      pickup_point: 'Образцово, ул. Вымышленная, 7', pickup_deadline: '2026-05-17', destination_country: 'KZ' });
    expect(result.events!.map(event => [event.local_time, event.provider_code, event.location, event.stage])).toEqual([
      ['2026-05-09', 'READY_FOR_PICK_UP', 'Образцово', 'ready_for_pickup'],
      ['2026-05-08', 'SENT_TO_PICK_UP_POINT', 'Образцово', 'in_transit'],
      ['2026-05-08', 'ACCEPTED_AT_SORTING_CENTER', 'Образцово', 'in_transit'],
      ['2026-05-06', 'SENT_TO_NEXT_CITY', 'Примерск', 'in_transit'],
      ['2026-05-05', 'ACCEPTED_FOR_DELIVERY', 'Примерск', 'accepted'],
      ['2026-05-04', 'CREATED', undefined, 'registered'],
    ]);
    expect(result.events!.every(event => event.time === undefined)).toBe(true);
    expect(JSON.stringify(result)).not.toContain('+70000000000');
  });

  it('expects an order on its way on its tariff’s day, and names an agreed day it cannot read yet', () => {
    const moving = (change: Record<string, unknown> = {}) => parseCdekSite(site(payload => {
      Object.assign(payload.data, change);
      for (const milestone of payload.data.statuses) if (milestone.code === 'READY_FOR_PICK_UP') milestone.completed = false;
    }), ORDER);
    expect(moving()).toMatchObject({ current_stage: 'in_transit', expected_delivery: '2026-05-12' });
    expect(moving()).not.toHaveProperty('unread_estimates');
    expect(moving({ deliveryAgreementDate: '2026-05-11' })).toMatchObject({ unread_estimates: ['deliveryAgreementDate'] });
    expect(parseCdekSite(site(), ORDER).expected_delivery).toBeNull();
  });

  it('gives the current milestone without scans the instant the reply sets it at', () => {
    const delivered = site(payload => {
      Object.assign(payload.data.statuses[3]!, { date: '2026-05-10', completed: true });
      payload.data.status = { code: 'DELIVERED', name: 'Вручён', note: null, date: '2026-05-10', timestamp: '2026-05-10T06:15:00Z' };
    });
    const result = parseCdekSite(delivered, ORDER);
    expect(result).toMatchObject({ status: 'delivered', last_update: '2026-05-10T06:15:00Z', delivered_at: '2026-05-10T06:15:00Z' });
    expect(result.events![0]).toEqual({ time: '2026-05-10T06:15:00Z', provider_code: 'DELIVERED', description: 'Вручён', stage: 'delivered',
      stage_source: 'carrier_map' });
    // A status set on another day keeps the milestone's day alone.
    delivered.data.status.date = '2026-05-11';
    expect(parseCdekSite(delivered, ORDER).events![0]).toMatchObject({ local_time: '2026-05-10', provider_code: 'DELIVERED' });
  });

  it('binds the reply to the whole order and rejects malformed histories', () => {
    expect(() => parseCdekSite(site(), 'AK-000000017')).toThrow('different order');
    expect(() => parseCdekSite(site(payload => { payload.data.type = 'OTHER'; }), ORDER)).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    for (const change of [
      (payload: Site) => { payload.success = false; },
      (payload: Site) => { payload.data.statuses = {} as never; },
      (payload: Site) => { payload.data.statuses[1]!.items = [{ name: 'Примерск', statuses: null }]; },
      (payload: Site) => { payload.data.statuses[0]!.date = '2026-02-30'; },
      (payload: Site) => { payload.data.statuses[0]!.code = 'created'; },
    ]) expect(() => parseCdekSite(site(change), ORDER)).toThrow(expect.objectContaining({ kind: 'schema' }));
    expect(() => parseCdekSite(site(payload => { payload.data.statuses.forEach(milestone => { milestone.completed = false; }); }), ORDER))
      .toThrow(expect.objectContaining({ name: 'NoHistoryError' }));
  });

  it('asks the site through TRAWL for an AK order the app’s service does not know, hyphen restored', async () => {
    expect([cdekSiteOrder(KAZAKH), cdekSiteOrder(PICKUP), cdekSiteOrder('AK0000000009')]).toEqual([ORDER, null, null]);
    const fetcher = fetcherFor(captured(text('site')));
    const recorder = { ...NOOP_RECORDER, step: vi.fn(), lookup: vi.fn() };
    await expect(withTrawl(fetcher, recorder).track({ number: KAZAKH }, { budgetMs: 60_000 })).resolves.toMatchObject({ current_stage: 'ready_for_pickup' });
    expect(fetcher.mock.calls.map(([url]) => String(url))).toEqual([`${CDEK_ENDPOINT}${KAZAKH}`, TRAWL]);
    const request = JSON.parse(String(fetcher.mock.calls[1]![1]?.body));
    expect(request).toMatchObject({ url: `https://www.cdek.ru/ru/tracking/?order_id=${ORDER}`, skipHttp: true, maxTier: 3,
      captureResponses: [CDEK_SITE_API], settleTimeout: 5_000 });
    expect(request.maxTimeout).toBeLessThanOrEqual(45_000);
    expect(recorder.step.mock.calls.map(([step]) => [step.step, step.outcome])).toEqual([['direct', 'not_found'], ['trawl', 'ok']]);
    // A bot check on the app's service sends the order to the site too.
    const blocked = fetcherFor(captured(text('site')), () => reply('{"message":"Forbidden"}', 403));
    await expect(withTrawl(blocked).track({ number: KAZAKH })).resolves.toMatchObject({ current_stage: 'ready_for_pickup' });
  });

  it('keeps the site’s not-found notice, its refusals and unreadable replies apart', async () => {
    for (const [page, kind] of [
      [captured(text('site-not-found'), 404), 'not_found'],
      [captured('{"success":false,"code":404,"error":[{"code":"route_missing"}]}', 404), 'transport'],
      [captured(null, 403), 'challenge'],
      [captured(null, 429, { headers: { 'retry-after': '30' } }), 'rate_limited'],
      [captured(text('site'), 200, { truncated: true }), 'transport'],
      [captured('<html></html>', 200), 'schema'],
      [JSON.stringify({ ...JSON.parse(captured(null)), capturedResponses: [] }), 'challenge'],
    ] as const) {
      await expect(withTrawl(fetcherFor(page)).track({ number: KAZAKH }), page.slice(0, 80)).rejects.toMatchObject({ kind });
    }
    const waited = fetcherFor(captured(null, 429, { headers: { 'retry-after': '30' } }));
    await expect(withTrawl(waited).track({ number: KAZAKH })).rejects.toMatchObject({ retryAfterMs: 30_000 });
  });

  it('leaves other orders, recognition, a definite answer and a host without TRAWL to the app’s service', async () => {
    const fetcher = fetcherFor(captured(text('site')));
    await expect(withTrawl(fetcher).track({ number: ABSENT })).rejects.toMatchObject({ kind: 'not_found' });
    await expect(withTrawl(fetcher).recognize!(KAZAKH)).resolves.toEqual({ known: false });
    await expect(carrier(fetcher).track({ number: KAZAKH })).rejects.toMatchObject({ kind: 'not_found' });
    const limited = fetcherFor(captured(text('site')), () => reply('{"message":"Слишком много запросов","code":"tracing.tracking_limit_exceeded"}', 400));
    await expect(withTrawl(limited).track({ number: KAZAKH })).rejects.toMatchObject({ kind: 'rate_limited' });
    expect([...fetcher.mock.calls, ...limited.mock.calls].some(([url]) => String(url) === TRAWL)).toBe(false);
  });

  it('offers CDEK for an AK order and asks only its site about it, in the browser phase', () => {
    const asked = (number: string, phase?: 'browser') => recognitionCandidates(number, { phase, countryHint: 'KZ' }).map(({ carrier }) => carrier);
    for (const number of [KAZAKH, ORDER, 'ak-000000009']) {
      expect(detectCarrierMatch(number), number).toMatchObject({ carrier: 'unknown', confidence: 'low', candidates: expect.arrayContaining(['cdek']) });
      expect(asked(number), number).not.toContain('cdek');
      expect(asked(number, 'browser'), number).toEqual(['cdek']);
    }
    // The app's own waybills stay with HTTP recognition.
    expect(asked('10000000009')).toContain('cdek');
    expect(asked('10000000009', 'browser')).not.toContain('cdek');
    for (const number of ['AK00000009', 'AK0000000009', 'KA000000009', 'AB000000009', 'AKA00000009', 'AK000000009KZ']) {
      expect(detectCarrierMatch(number).candidates, number).not.toContain('cdek');
      expect([...asked(number), ...asked(number, 'browser')], number).not.toContain('cdek');
    }
  });

  it('confirms an AK order on the site alone through TRAWL, within the browser phase’s budget', async () => {
    const fetcher = fetcherFor(captured(text('site')));
    await expect(withTrawl(fetcher).recognizeWithBrowser!(KAZAKH, { budgetMs: 20_000 })).resolves.toMatchObject({
      known: true, lastActivityAt: null, lastActivityLocal: '2026-05-09T00:00:00', result: { current_stage: 'ready_for_pickup' } });
    expect(fetcher.mock.calls.map(([url]) => String(url))).toEqual([TRAWL]);
    // TRAWL answers within its own time and leaves the rest of the budget to carry that answer back.
    const { maxTimeout } = JSON.parse(String(fetcher.mock.calls[0]![1]?.body));
    expect(maxTimeout).toBeGreaterThan(17_000);
    expect(maxTimeout).toBeLessThanOrEqual(18_000);
    await expect(withTrawl(fetcherFor(captured(text('site-not-found'), 404))).recognizeWithBrowser!(KAZAKH)).resolves.toEqual({ known: false, lastActivityAt: null });
    await expect(withTrawl(fetcherFor(captured(null, 403))).recognizeWithBrowser!(KAZAKH)).rejects.toMatchObject({ kind: 'challenge' });
  });

  it('leaves other numbers, a standing refusal and a short budget without a browser read', async () => {
    const fetcher = fetcherFor(captured(text('site')));
    await expect(withTrawl(fetcher).recognizeWithBrowser!(PICKUP)).resolves.toEqual({ known: false, lastActivityAt: null });
    await expect(withTrawl(fetcher).recognizeWithBrowser!('AK-0000')).resolves.toEqual({ known: false, lastActivityAt: null });
    for (const previous of [new RateLimitedError('CDEK'), new SchemaError('CDEK', 'malformed')]) {
      await expect(withTrawl(fetcher).recognizeWithBrowser!(KAZAKH, {}, previous)).rejects.toBe(previous);
    }
    await expect(withTrawl(fetcher).recognizeWithBrowser!(KAZAKH, { budgetMs: 5_000 })).rejects.toMatchObject({ name: 'BudgetExceededError' });
    await expect(carrier(fetcher).recognizeWithBrowser!(KAZAKH)).rejects.toMatchObject({ kind: 'challenge' });
    expect(fetcher).not.toHaveBeenCalled();
  });
});

describe('CDEK status vocabulary', () => {
  it('records every code the map knows with the stage it gives', () => {
    for (const entry of statuses.entries) {
      if (!entry.code) continue;
      expect(cdekStage(entry.code), entry.code).toBe(entry.stage);
      expect(statusMap.stage(entry.code, (entry.wording ?? 'synthetic wording').toLowerCase()), entry.code).toBe(entry.stage);
    }
    for (const code of ['constructor', 'toString', 'UNKNOWN']) expect(statusMap.stage(code, 'synthetic wording'), code).toBeUndefined();
    expect(statusMap.stage(null, 'вручён')).toBeUndefined();
    expect(statusMapAnswer({ carrier: 'cdek', providerCode: 'READY_FOR_PICK_UP', description: 'Поступил. Заберите заказ' }))
      .toEqual({ kind: 'mapped', stage: 'ready_for_pickup' });
    expect(statusMapAnswer({ carrier: 'cdek', providerCode: 'UNKNOWN', description: 'Неизвестно' }))
      .toEqual({ kind: 'intentional_gap', note: expect.any(String) });
    // An international order's export clearance holds it in customs; its dispatch abroad moves it on.
    expect(statusMapAnswer({ carrier: 'cdek', providerCode: 'SENDER_COUNTRY_CUSTOM_CLEARANCE', description: 'Таможенное оформление в стране отправления' }))
      .toEqual({ kind: 'mapped', stage: 'customs' });
    expect(statusMapAnswer({ carrier: 'cdek', providerCode: 'SENT_TO_RECEIVER_COUNTRY', description: 'Отправлен в страну назначения' }))
      .toEqual({ kind: 'mapped', stage: 'in_transit' });
  });

  it('stages the leg labels a provider relays, which carry no code', () => {
    for (const entry of statuses.entries) {
      if (entry.code) continue;
      expect(cdekScan(entry.wording!), entry.wording).toEqual({ stage: entry.stage, wording: entry.wording });
      expect(cdekScan(`${entry.wording!.toUpperCase()}.`), entry.wording).toMatchObject({ stage: entry.stage });
      expect(statusMap.stage(null, entry.wording!.toLowerCase()), entry.wording).toBe(entry.stage);
    }
    expect(cdekScan('Вручён')).toBeUndefined();
  });
});
