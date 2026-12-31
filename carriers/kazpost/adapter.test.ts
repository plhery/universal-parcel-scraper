import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { recognitionAskedCarriers } from '../../core/catalog/recognition.js';
import { statusMapAnswer } from '../../core/catalog/statusMaps.js';
import { detectCarrierMatch, parseTrackingInput } from '../../core/detection/index.js';
import { normalizeStatusWording } from '../../core/status/statusMap.js';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { createTracker } from '../../facade/index.js';
import { dateLocalClocks } from '../../places/clocks.js';
import { viewerText } from '../../testing/viewerText.js';
import { adapter, KAZPOST_TRACKING_API, KazpostTracker, kazpostUrls } from './adapter.js';
import { KAZPOST_OFFICES, kazpostWeek, officeOf } from './offices.js';
import { kazpostJson, normalizeKazpostNumber, parseKazpost } from './parser.js';
import { isHiddenKazpostCode, kazpostStage, kazpostUndone, kazpostWording, statusMap } from './status.js';
import statuses from './statuses.json' with { type: 'json' };

const DELIVERED = 'ZZ000000014KZ';
const PICKUP = 'ZZ000000028KZ';
const IN_TRANSIT = 'ZZ000000031KZ';
const SUMMARY_ONLY = 'ZZ000000045KZ';
const UNKNOWN = 'ZZ000000059KZ';
const INBOUND = 'ZZ000000028CN';
type Json = Record<string, unknown>;
type Day = { date: string; activity: Json[] };
const fixture = (name: string) => readFileSync(new URL(`./fixtures/${name}.json`, import.meta.url), 'utf8');
const json = (name: string) => JSON.parse(fixture(name)) as Json;
const replies = (name: string) => [json(`${name}.summary`), json(`${name}.events`)] as const;
const reply = (body: string, status = 200, type = 'application/json') => new Response(body, { status, headers: { 'Content-Type': type } });
const carrier = (fetcher: typeof fetch) => adapter({ fetcher, recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });
// Answers the summary and history routes with the named fixtures.
const serve = (name: string) => vi.fn<typeof fetch>(async (input) => reply(String(input).endsWith('/events')
  ? fixture(name === 'not-found' ? 'not-found' : `${name}.events`) : fixture(name === 'not-found' ? 'not-found' : `${name}.summary`)));
// One scan as the history lists it, at a synthetic office.
const scan = (time: string, code: string, name = 'Отделение Образцово', city = 'Город Образцово, улица Почтовая, дом 4') =>
  ({ time, zip: '000011', city, cityKz: city, name, x_dep_id: '000004/01', status: [code], dep_code: '000004/01',
    nondlv_reason: null, return_reason: null, forward_reason: null });
const history = (number: string, days: Day[]) => ({ trackid: number, events: days, timestamp: '12:00:00 10.02.2026' });
const BLOCKED = '<!DOCTYPE html><html><head><title>Just a moment...</title></head><body><div class="cf-turnstile"></div></body></html>';
const SHELL = '<!doctype html><html lang="kk"><head><title>АО «Казпочта»</title></head><body><div id="root"></div></body></html>';

describe('Kazpost tracking adapter', () => {
  it('asks the tracking API for the whole code’s summary and history, through the supplied transport', async () => {
    const fetcher = serve('delivered');
    const recorder = { ...NOOP_RECORDER, step: vi.fn(), lookup: vi.fn() };
    await expect(new KazpostTracker({ fetcher, recorder, userAgent: 'SyntheticHost/1.0' }).fetch(' zz 000 000 014 kz ', { budgetMs: 1000.5 }))
      .resolves.toMatchObject({ status: 'delivered' });
    expect(fetcher.mock.calls.map(([url]) => String(url))).toEqual([`${KAZPOST_TRACKING_API}${DELIVERED}`, `${KAZPOST_TRACKING_API}${DELIVERED}/events`]);
    expect(kazpostUrls(DELIVERED)).toEqual({ summary: `${KAZPOST_TRACKING_API}${DELIVERED}`, history: `${KAZPOST_TRACKING_API}${DELIVERED}/events` });
    for (const [, init] of fetcher.mock.calls) {
      expect(init).toMatchObject({ method: 'GET', redirect: 'manual', signal: expect.any(AbortSignal),
        headers: { Accept: 'application/json', 'Accept-Language': 'ru', 'User-Agent': 'SyntheticHost/1.0' } });
    }
    expect(recorder.step).toHaveBeenCalledWith(expect.objectContaining({ carrier: 'kazpost', step: 'direct', outcome: 'ok' }));
    expect(recorder.lookup).toHaveBeenCalledTimes(1);
  });

  it('reads a courier delivery newest first with each office’s wall clock, with the receiver, without the page’s hidden paperwork or the sender', () => {
    const result = parseKazpost(...replies('delivered'), DELIVERED);
    const exchange = 'Международный пункт обмена Примерск';
    const delivery = 'Отделение доставки Образцово';
    expect(result).toMatchObject({ status: 'delivered', current_stage: 'delivered', current_stage_source: 'carrier_map',
      last_status_text: 'Вручено', last_update: null, last_update_local: '2026-02-03T16:11:19', expected_delivery: null,
      weight_kg: 1.25, destination_country: 'KZ', sender_name: 'Example Sender', receiver_name: 'Тестовый Получатель',
      receiver_address: 'Город Образцово, улица Вымышленная, дом 9, квартира 9, 000009' });
    expect(result.events!.map(event => [event.local_time, event.location, event.description, event.stage, event.provider_code])).toEqual([
      // The handover and the courier's delivery at the same second keep the order they were made in.
      ['2026-02-03T16:11:19', delivery, 'Вручено', 'delivered', 'DPAY_I'],
      ['2026-02-03T16:11:19', delivery, 'Доставлено курьером', 'delivered', 'DLV_HAND'],
      ['2026-02-03T09:37:42', delivery, 'Передано почтальону/курьеру на доставку', 'out_for_delivery', 'DLV_I'],
      ['2026-02-03T00:56:38', delivery, 'Прибыло в пункт доставки', 'in_transit', 'STR_EMS'],
      ['2026-02-03T00:40:12', delivery, 'Прибыло в центр сортировки', 'in_transit', 'PRC'],
      ['2026-02-02T11:18:27', exchange, 'Отправлено из центра сортировки', 'in_transit', 'SND'],
      ['2026-02-02T05:55:11', exchange, 'Прошло таможенное оформление', 'in_transit', 'SNDZONE_T'],
      ['2026-02-02T04:47:22', exchange, 'Принято почтовое отправление', 'accepted', 'Registered'],
    ]);
    expect(result.events!.every(event => event.time === undefined && event.stage_source === 'carrier_map')).toBe(true);
    expect(result).not.toHaveProperty('pickup_point');
    expect(result).not.toHaveProperty('summary_only');
    expect(result).not.toHaveProperty('delivered_at');
    expect(JSON.stringify(result)).not.toMatch(/Example Street|\+7 000|000000|Авиа|Обыкновенное/);
  });

  it('names the office an item waits at as its pickup point, also once collected there, and none for an item that moved on', () => {
    const waiting = parseKazpost(...replies('pickup'), PICKUP);
    const office = 'Почтовое отделение Образцово-4\nГород Образцово, улица Почтовая, дом 4, 000011';
    expect(waiting).toMatchObject({ status: 'out_for_delivery', current_stage: 'ready_for_pickup', pickup_point: office,
      last_status_text: 'Ожидает получателя в пункте выдачи', last_update_local: '2026-02-06T18:05:00', weight_kg: 0.4 });
    expect(waiting.events!.map(event => [event.provider_code, event.stage])).toEqual([
      ['STR', 'ready_for_pickup'], ['NONDLV', 'failed_attempt'], ['DLV', 'out_for_delivery'], ['PRC', 'in_transit'],
      ['SND', 'in_transit'], ['PRC', 'in_transit'], ['SND', 'in_transit'], ['RCPOPS', 'accepted'],
    ]);
    const [summary, events] = replies('pickup');
    const later = (codes: string[]) => ({ ...events, events: [{ date: '07.02.2026', activity: codes.map((code, index) =>
      scan(`1${9 - index}:00:00`, code, 'Почтовое отделение Образцово-4')) }, ...(events.events as Day[])] });
    expect(parseKazpost(summary, later(['ISSPAY']), PICKUP)).toMatchObject({ status: 'delivered', current_stage: 'delivered', pickup_point: office });
    const moved = parseKazpost(summary, later(['DPAY', 'RDR']), PICKUP);
    expect(moved).toMatchObject({ status: 'delivered', last_status_text: 'Успешно вручено адресату' });
    expect(moved).not.toHaveProperty('pickup_point');
  });

  it('shows when the office an item waits at is open, from the office finder of post.kz', async () => {
    const office = { name: 'Почтовое отделение  Образцово -4', index: '000011', house: '4', status: '1', schedule: 'пн-пт 09:00-18:00 обед 13:00-14:00 сб 09:00-14:00 вс - выходной' };
    const others = [{ ...office, name: 'Супермаркет посылок при Почтовое отделение Образцово-4', schedule: 'Круглосуточно' }, { ...office, index: '000012' }, { ...office, status: '0' }];
    const track = async (answer: (init?: RequestInit) => Response | Promise<Response>, name = 'pickup', number = PICKUP, budgetMs = 5_000) => {
      const history = serve(name);
      const asked: unknown[] = [];
      const tracker = new KazpostTracker({ fetcher: async (input, init) => {
        if (String(input) !== KAZPOST_OFFICES) return history(input, init);
        asked.push(JSON.parse(String(init!.body)));
        return answer(init);
      } });
      return { asked, result: await tracker.fetch(number, { budgetMs }), again: () => tracker.fetch(number, { budgetMs }) };
    };
    const { asked, result, again } = await track(() => Response.json([...others, office]));
    const day = [['09:00', '13:00'], ['14:00', '18:00']];
    const week = [day, day, day, day, day, [['09:00', '14:00']], []];
    expect(result).toMatchObject({ current_stage: 'ready_for_pickup', pickup_point: expect.stringContaining('Образцово-4\n'), pickup_hours: { time_zone: 'Asia/Almaty', week } });
    expect((await again()).pickup_hours?.week).toEqual(week);
    expect(asked).toEqual([{ address: 'Почтовое отделение Образцово-4' }]);
    const history = { ...result, pickup_hours: undefined };
    for (const answer of [() => Response.json(others), () => Response.json([office, office]), () => Response.json({ error: 'none' }), () => Response.json([{ ...office, schedule: null }]),
      () => Response.json([{ ...office, status_desc: 'Временно закрыт' }]),
      () => new Response(BLOCKED, { status: 403 }), () => reply(SHELL)]) {
      expect((await track(answer)).result).toEqual(history);
    }
    // A finder that hangs costs the lookup neither its history nor its time.
    expect((await track((init) => new Promise((_, reject) => { init!.signal!.addEventListener('abort', () => { reject(init!.signal!.reason as Error); }); }), 'pickup', PICKUP, 1_700)).result).toEqual(history);
    for (const [name, number] of [['delivered', DELIVERED], ['in-transit', IN_TRANSIT]] as const) {
      expect((await track(() => Response.json([office]), name, number)).asked).toEqual([]);
    }
    const recognized = vi.fn(serve('pickup'));
    await carrier(recognized).recognize!(PICKUP, {});
    expect(recognized).toHaveBeenCalledTimes(2);
  });

  it('tells offices of one name apart by their postcode, or by their house number', () => {
    const village = (index: string, house: string) => ({ name: 'СОПС с.Образцово', index, house, schedule: '' });
    const offices = [village('000021', '46'), village('000022', '2')];
    expect(officeOf('СОПС с. Образцово\nСело Образцово, улица Почтовая, дом 9, 000022', offices)).toBe(offices[1]);
    expect(officeOf('СОПС с.Образцово\nСело Образцово, улица Почтовая, сооружение 46/1', offices)).toBe(offices[0]);
    expect(officeOf('СОПС с.Образцово\nг. Образцово, мкр. Почтовый, д. 2А', offices)).toBe(offices[1]);
    for (const point of ['СОПС с.Образцово', 'СОПС с.Образцово\nСело Образцово', 'СОПС с.Образцово\nулица Почтовая, дом 9', 'СОПС с.Другое\nулица Почтовая, дом 2', 'СОПС с.Образцово\nдом 2, 000023']) {
      expect(officeOf(point, offices), point).toBeNull();
    }
  });

  it('reads a schedule only when all of it can be read', () => {
    const [day, short, whole] = [[['09:00', '18:00']], [['09:00', '14:00']], [['00:00', '24:00']]];
    const split = [['09:00', '13:00'], ['14:00', '18:00']];
    const all = (hours: unknown) => Array.from({ length: 7 }, () => hours);
    for (const [schedule, week] of [
      ['пн-пт: 09:00 -18:00 без перерыва сб 09:00-14:00 без перерыва вс - выходной', [day, day, day, day, day, short, []]],
      ['пн-пт: 09:00-18:00 перерыв 13:00-14:00; сб: 09:00-14:00; вс- выходной', [split, split, split, split, split, short, []]],
      ['пн - пт 09:00-18:00 сб 09:00-14:00 (только выдача) вс выходной', [day, day, day, day, day, short, []]],
      ['пн-пт: 09:00 до 18:00, сб, вс-выходной', [day, day, day, day, day, [], []]],
      ['пн ср 09:00-18:00', [day, null, day, null, null, null, null]],
      ['ежедневно 09:00-18:00 без обеда', all(day)], ['пн-вс 09:00-18:00', all(day)], ['Круглосуточно', all(whole)],
    ] as const) expect(kazpostWeek(schedule), schedule).toEqual(week);
    for (const schedule of ['', 'null', 'пн-в10:00-21:00', 'пн-пт 09:00-18:00 обед сб 09:00-14:00', 'пн-пт 09:00-18:00 (только прием)', 'пн-пт 18:00-09:00', 'пн-пт', 'пт-пн 09:00-18:00',
      'пн-пт 09:00-18:00 пт 09:00-14:00', 'пн ср пт 09:00-16:00 вт чт 10:00-16:00 обед 13:00-14:00', 'пн-пт 09:00-18:00 обед 17:00-19:00', 'Круглосуточно сб выходной', 'с 09:00 каждый день']) {
      expect(kazpostWeek(schedule), schedule).toBeNull();
    }
  });

  it('names an office with its town, and with the region or the city of a village', () => {
    const [summary] = replies('in-transit');
    const place = (name: string, city: string) =>
      parseKazpost(summary, history(IN_TRANSIT, [{ date: '25.11.2026', activity: [scan('17:39:17', 'SND', name, city)] }]), IN_TRANSIT).events![0]!.location;
    expect(place('Участок Темиртауского узла', 'Карагандинская Область, Город областного значения Темиртау, Микрорайон 90, дом 2'))
      .toBe('Участок Темиртауского узла, Темиртау');
    expect(place('Участок сортировки', 'Алматинская Область, Илийский Район, Казциковский Сельский округ, Село Казцик, улица Образцовая'))
      .toBe('Участок сортировки, Казцик, Алматинская Область');
    expect(place('СОПС с.Томарлы', 'Атырауская Область, Город областного значения Атырау, Село Томарлы, улица Образцовая'))
      .toBe('СОПС с.Томарлы, Атырау');
    expect(place('Партнёр', 'улица Образцовая, 4')).toBe('Партнёр, улица Образцовая, 4, 000011');
  });

  it('gives no place for the foreign post a scan abroad names, and dates that scan on the destination\'s clock once it says the item got there', () => {
    // A synthetic item to the US. Abroad, the office and its town are both "VPS".
    const [summary] = replies('in-transit');
    const abroad = { ...summary, receiver: { ...(summary.receiver as Json), country: 'US' } };
    const result = parseKazpost(abroad, history(IN_TRANSIT, [
      { date: '05.12.2026', activity: [scan('09:12:00', 'EDF', 'VPS', 'VPS')] },
      { date: '28.11.2026', activity: [scan('16:06:00', 'EMD', 'VPS', 'VPS')] },
      { date: '25.11.2026', activity: [scan('17:39:17', 'SND', 'Сортировочный центр Астана', 'Астана')] },
    ]), IN_TRANSIT);
    expect(result.events!.map(event => event.location ?? null)).toEqual([null, null, 'Сортировочный центр Астана, Астана, 000011']);
    expect(result).toMatchObject({ current_stage: 'ready_for_pickup', destination_country: 'US' });
    expect(result).not.toHaveProperty('pickup_point');
    expect(dateLocalClocks('kazpost', result).events!.map(event => [event.time, event.time_zone, event.time_zone_basis])).toEqual([
      ['2026-12-05T09:12:00-05:00', 'America/New_York', 'destination'],
      ['2026-11-28T16:06:00-05:00', 'America/New_York', 'destination'],
      ['2026-11-25T17:39:17+05:00', 'Asia/Almaty', 'place'],
    ]);
  });

  it('dates the US delivery office\'s scans on the clock of the receiver\'s state, and the exchange office\'s on the destination\'s', () => {
    const [summary] = replies('in-transit');
    const to = (postcode: string) => ({ ...summary, receiver: { ...(summary.receiver as Json), country: 'US', x_postindex: postcode } });
    const days = history(IN_TRANSIT, [
      { date: '16.12.2026', activity: [scan('13:49:00', 'EMI', 'VPS', 'VPS')] },
      { date: '28.11.2026', activity: [scan('16:06:00', 'EMD', 'VPS', 'VPS')] },
      { date: '25.11.2026', activity: [scan('17:39:17', 'SND', 'Сортировочный центр Астана', 'Астана')] },
    ]);
    // A synthetic Illinois ZIP code, as Kazpost writes it: five digits, a sixth and the extension, or five alone.
    for (const postcode of ['606011-0000', '60601']) {
      const result = parseKazpost(to(postcode), days, IN_TRANSIT);
      expect(result).toMatchObject({ current_stage: 'delivered', last_update: '2026-12-16T13:49:00-06:00', last_update_local: '2026-12-16T13:49:00' });
      expect(result.receiver_address).toBe(`Город Образцово, улица Вымышленная, дом 9, квартира 9, ${postcode}`);
      expect(dateLocalClocks('kazpost', result).events!.map(event => [event.time, event.time_zone, event.time_zone_basis])).toEqual([
        ['2026-12-16T13:49:00-06:00', 'America/Chicago', 'destination'],
        ['2026-11-28T16:06:00-05:00', 'America/New_York', 'destination'],
        ['2026-11-25T17:39:17+05:00', 'Asia/Almaty', 'place'],
      ]);
    }
    // Six digits from 0 could be a padded code; with no state, the destination's clock stays.
    expect(dateLocalClocks('kazpost', parseKazpost(to('060601'), days, IN_TRANSIT)).events![0]).toMatchObject({
      time: '2026-12-16T13:49:00-05:00', time_zone: 'America/New_York' });
  });

  it('dates the sending post\'s scans of an item to Kazakhstan on that post\'s clock', () => {
    const times = (number: string) => {
      const [summary] = replies('in-transit');
      const days = history(number, [
        { date: '03.12.2026', activity: [scan('10:09:00', 'PRC')] },
        { date: '06.11.2026', activity: [scan('03:01:00', 'EMC', 'VPS', 'VPS'), scan('03:00:00', 'EMB', 'VPS', 'VPS')] },
        { date: '05.11.2026', activity: [scan('10:33:00', 'EMA', 'VPS', 'VPS')] },
      ]);
      return dateLocalClocks('kazpost', parseKazpost({ ...summary, trackid: number }, days, number)).events!.map(event => event.time);
    };
    expect(times('ZZ000000028DE')).toEqual(['2026-12-03T10:09:00+05:00', '2026-11-06T03:01:00+01:00', '2026-11-06T03:00:00+01:00', '2026-11-05T10:33:00+01:00']);
    expect(times(INBOUND).at(-1)).toBe('2026-11-05T10:33:00+08:00');
  });

  it('cancels a corrected scan, keeps a scan listed twice once, and keeps a code nothing words for review', async () => {
    const result = await carrier(serve('in-transit')).track({ number: IN_TRANSIT });
    expect(result).toMatchObject({ status: 'in_transit', current_stage: 'in_transit', last_status_text: 'Прибыло в центр сортировки',
      last_update_local: '2026-02-08T06:25:00', weight_kg: 2, destination_country: 'KZ' });
    expect(result.events!.map(event => [event.local_time, event.provider_code])).toEqual([
      ['2026-02-08T06:25:00', 'PRC'], ['2026-02-08T06:00:00', 'PRC'], ['2026-02-07T19:00:00', 'SND'], ['2026-02-07T10:00:00', 'RCPOPS'],
    ]);
    const [summary, events] = replies('in-transit');
    const newer = { ...events, events: [{ date: '09.02.2026', activity: [scan('08:00:00', 'SAMPLE_NEW')] }, ...(events.events as Day[])] };
    const unknown = parseKazpost(summary, newer, IN_TRANSIT);
    expect(unknown).toMatchObject({ status: 'in_transit', current_stage: 'in_transit', last_status_text: 'SAMPLE_NEW',
      last_update_local: '2026-02-09T08:00:00' });
    expect(unknown.events![0]).toEqual({ local_time: '2026-02-09T08:00:00', location: 'Отделение Образцово',
      description: 'SAMPLE_NEW', provider_code: 'SAMPLE_NEW' });
    // A correction on one leg cancels that leg's scan; one without a leg cancels the latest on either.
    const legs = parseKazpost(summary, history(IN_TRANSIT, [{ date: '09.02.2026', activity: [
      scan('09:03:00', 'ISSPAY_UNDO_I'), scan('09:02:00', 'ISSPAY_I'), scan('09:01:00', 'STR_UNDO'), scan('09:00:00', 'STR'),
    ] }]), IN_TRANSIT);
    expect(legs).toMatchObject({ summary_only: true, provider_code: 'PRC', last_status_text: 'В пути' });
    const undone = parseKazpost(summary, history(IN_TRANSIT, [{ date: '09.02.2026', activity: [
      scan('09:03:00', 'DPAY_UNDO_O'), scan('09:02:00', 'DPAY_I'), scan('09:01:00', 'STR'),
    ] }]), IN_TRANSIT);
    expect(undone.events!.map(event => event.provider_code)).toEqual(['DPAY_I', 'STR']);
    expect(kazpostUndone('DLV_UNDO')).toEqual(['DLV', 'DLV_I', 'DLV_O']);
    expect(kazpostUndone('RDRSC_UNDO_O')).toEqual(['RDRSC_O']);
    expect(kazpostUndone('DLV')).toBeNull();
  });

  it('answers an item without a scan the page shows with its summary’s status, and one without either as having no history', () => {
    const result = parseKazpost(...replies('summary-only'), SUMMARY_ONLY);
    expect(result).toEqual({ status: 'in_transit', current_stage: 'accepted', current_stage_source: 'carrier_map',
      last_status_text: 'Зарегистрирован', provider_code: 'RCP', last_update: null, expected_delivery: null,
      weight_kg: 0.325, destination_country: 'PL', sender_name: 'Example Sender', receiver_name: 'Тестовый Получатель',
      receiver_address: 'Город Образцово, улица Вымышленная, дом 9, квартира 9, 000009', summary_only: true, events: [] });
    const [summary, events] = replies('summary-only');
    // What some posts and senders write in place of a name, and a phone after the address.
    const party = (receiver: Json, sender: Json) => parseKazpost({ ...summary, receiver, sender }, events, SUMMARY_ONLY);
    const unnamed = party({ name: '1', address: '1', country: 'KZ', x_postindex: '000009' }, { name: 'Не указан' });
    expect(unnamed).toMatchObject({ receiver_address: '000009', destination_country: 'KZ' });
    expect(unnamed).not.toHaveProperty('receiver_name');
    expect(unnamed).not.toHaveProperty('sender_name');
    expect(party({ name: 'Ana Ejemplo', address: 'Calle Inventada 3  +00000000000', x_postindex: '000000' }, {}))
      .toMatchObject({ receiver_name: 'Ana Ejemplo', receiver_address: 'Calle Inventada 3' });
    for (const phone of [' 7000000000', ', +7 (700) 000-00-00']) {
      const phoned = party({ name: `Тестовый Получатель${phone}`, address: 'улица Вымышленная, дом 9', x_postindex: '000009' }, {});
      expect(phoned.receiver_name, phone).toBe('Тестовый Получатель');
      expect(viewerText(phoned), phone).not.toMatch(/Получатель|Вымышленная|700/u);
    }
    const hidden = history(SUMMARY_ONLY, [{ date: '01.02.2026', activity: [scan('10:00:00', 'TRN'), scan('09:00:00', 'Act_G')] }]);
    expect(parseKazpost({ ...summary, status: 'Выдан', status_code: 'BOXISS', weight: 0, sender: {}, receiver: {} }, hidden, SUMMARY_ONLY))
      .toEqual({ status: 'delivered', current_stage: 'delivered', current_stage_source: 'carrier_map', last_status_text: 'Выдан',
        provider_code: 'BOXISS', last_update: null, expected_delivery: null, summary_only: true, events: [] });
    const unworded = parseKazpost({ ...summary, status: '', status_code: 'SAMPLE' }, events, SUMMARY_ONLY);
    expect(unworded).toMatchObject({ status: 'unknown', last_status_text: 'SAMPLE', provider_code: 'SAMPLE', summary_only: true });
    expect(unworded).not.toHaveProperty('current_stage');
    expect(() => parseKazpost({ ...summary, status: null, status_code: null }, events, SUMMARY_ONLY))
      .toThrow(expect.objectContaining({ kind: 'indeterminate', name: 'NoHistoryError' }));
  });

  it('answers an item the sender announced, which has no scan yet, as registered', async () => {
    const announced = { status_code: 'RCV_INFO', trackid: SUMMARY_ONLY, timestamp: '12:07:41 10.02.2026', status: 'Пост офис получил электронную информацию' };
    const registered = { status: 'pending', current_stage: 'registered', current_stage_source: 'carrier_map', provider_code: 'RCV_INFO',
      last_status_text: 'Пост офис получил электронную информацию', last_update: null, summary_only: true, events: [] };
    expect(parseKazpost(announced, history(SUMMARY_ONLY, []), SUMMARY_ONLY)).toEqual({ ...registered, expected_delivery: null });
    const fetcher = vi.fn<typeof fetch>(async (input) => reply(JSON.stringify(String(input).endsWith('/events') ? history(SUMMARY_ONLY, []) : announced)));
    await expect(createTracker({ fetcher, providers: [], env: {} }).track({ number: SUMMARY_ONLY, carrier: 'kazpost' }, { budgetMs: 3000 }))
      .resolves.toMatchObject({ carrier: 'kazpost', source: 'kazpost', result: registered });
    await expect(carrier(fetcher).recognize!(SUMMARY_ONLY, {})).resolves.toEqual({ known: true, lastActivityAt: null });
  });

  it('reads the tracker’s notice for this number as a missing item, and any other notice as inconclusive', async () => {
    const notFound = json('not-found');
    expect(() => parseKazpost(notFound, notFound, UNKNOWN)).toThrow(expect.objectContaining({ kind: 'not_found' }));
    await expect(carrier(serve('not-found')).track({ number: UNKNOWN })).rejects.toMatchObject({ kind: 'not_found' });
    // The notice in the other languages the API writes it in.
    for (const error of [`Бұл ${UNKNOWN} трек нөмірі бойынша ақпарат жоқ. Трек нөмірінің дұрыстығын тексеріңіз.`,
      `There is no information on this tracking number ${UNKNOWN}. Check the correctness of the track number.`]) {
      expect(() => parseKazpost({ ...notFound, error }, notFound, UNKNOWN), error).toThrow(expect.objectContaining({ kind: 'not_found' }));
    }
    const other = { ...notFound, error: 'Sample service notice' };
    expect(() => parseKazpost(other, other, UNKNOWN)).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    // An item the summary knows and the history does not is no answer either way.
    const [summary] = replies('delivered');
    expect(() => parseKazpost(summary, { ...notFound, trackid: DELIVERED, error: (notFound.error as string).replaceAll(UNKNOWN, DELIVERED) }, DELIVERED))
      .toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    // A notice for another number is not this number's answer.
    expect(() => parseKazpost(notFound, notFound, DELIVERED)).toThrow(expect.objectContaining({ kind: 'schema' }));
    expect(() => parseKazpost({ ...notFound, trackid: DELIVERED }, notFound, UNKNOWN)).toThrow(expect.objectContaining({ kind: 'schema' }));
  });

  it('reads a block page as a challenge, even with HTTP 200, and anything else that is not JSON as a changed service', async () => {
    expect(() => kazpostJson(BLOCKED)).toThrow(expect.objectContaining({ kind: 'challenge' }));
    expect(() => kazpostJson(SHELL)).toThrow(expect.objectContaining({ kind: 'schema' }));
    expect(kazpostJson('\uFEFF{"trackid":"ZZ000000014KZ"}')).toEqual({ trackid: DELIVERED });
    const lookup = (body: string, type = 'text/html') => carrier(vi.fn<typeof fetch>().mockImplementation(async () => reply(body, 200, type)))
      .track({ number: DELIVERED });
    await expect(lookup(BLOCKED)).rejects.toMatchObject({ kind: 'challenge' });
    await expect(lookup(SHELL)).rejects.toMatchObject({ kind: 'schema' });
    await expect(lookup('  ')).rejects.toMatchObject({ kind: 'indeterminate' });
  });

  it('binds both replies to the whole requested code and rejects a changed reply', () => {
    const [summary, events] = replies('delivered');
    expect(() => parseKazpost(summary, events, 'ZZ000000062KZ')).toThrow(expect.objectContaining({ kind: 'schema', message: 'Kazpost answered for a different item' }));
    expect(() => parseKazpost(summary, { ...events, trackid: 'ZZ000000062KZ' }, DELIVERED)).toThrow(expect.objectContaining({ kind: 'schema' }));
    expect(() => parseKazpost({ ...summary, trackid: undefined }, events, DELIVERED)).toThrow(expect.objectContaining({ kind: 'schema' }));
    expect(parseKazpost({ ...summary, trackid: DELIVERED.toLowerCase() }, events, DELIVERED).events).toHaveLength(8);
    const days = events.events as Day[];
    const withDay = (day: unknown) => ({ ...events, events: [day, ...days.slice(1)] });
    const first = days[0]!;
    const withScan = (change: Json) => withDay({ ...first, activity: [{ ...first.activity[0], ...change }, ...first.activity.slice(1)] });
    for (const changed of [
      [], 'events', { ...events, events: undefined }, { ...events, events: {} }, withDay(null), withDay({ ...first, activity: undefined }),
      withDay({ ...first, date: '2026-02-03' }), withDay({ ...first, date: '30.02.2026' }), withScan({ time: '16:11' }), withScan({ time: '24:00:00' }),
      withScan({ status: 'DPAY_I' }), withScan({ status: [] }), withScan({ status: [7] }), withDay([]),
      history(DELIVERED, [{ date: '03.02.2026', activity: Array.from({ length: 2_001 }, () => scan('10:00:00', 'PRC')) }]),
    ]) {
      expect(() => parseKazpost(summary, changed, DELIVERED), JSON.stringify(changed).slice(0, 80)).toThrow(expect.objectContaining({ kind: 'schema' }));
    }
    expect(() => parseKazpost(null, events, DELIVERED)).toThrow(expect.objectContaining({ kind: 'schema' }));
  });

  it('takes S10 codes with a valid check digit, from any post, and nothing else, without a request', async () => {
    const fetcher = vi.fn<typeof fetch>();
    for (const number of ['ZZ000000015KZ', 'ZZ00000001KZ', 'ZZ000000014KZX', 'Z7000000014KZ', '+77000000000', '87000000000', 'SAMPLETRACKING', `ZZ${'0'.repeat(70)}`]) {
      await expect(carrier(fetcher).track({ number }), number).rejects.toMatchObject({ kind: 'invalid_input' });
      await expect(carrier(fetcher).recognize!(number)).resolves.toEqual({ known: false });
    }
    expect(fetcher).not.toHaveBeenCalled();
    expect(normalizeKazpostNumber(' zz-000-000-028 cn ')).toBe(INBOUND);
  });

  it('recognizes a known item and an unknown code from plain HTTP', async () => {
    // A local clock dates the last activity without an instant.
    await expect(carrier(serve('delivered')).recognize!(DELIVERED)).resolves.toEqual({ known: true, lastActivityAt: null, lastActivityLocal: '2026-02-03T16:11:19', finished: true });
    await expect(carrier(serve('summary-only')).recognize!(SUMMARY_ONLY)).resolves.toEqual({ known: true, lastActivityAt: null });
    await expect(carrier(serve('not-found')).recognize!(UNKNOWN)).resolves.toEqual({ known: false });
  });

  it.each([[403, 'challenge'], [429, 'rate_limited'], [302, 'indeterminate'], [404, 'transport'], [410, 'transport'],
    [500, 'indeterminate'], [503, 'maintenance']] as const)(
    'keeps HTTP %s as %s during retrieval and recognition, without a retry', async (status, kind) => {
      const fetcher = vi.fn<typeof fetch>().mockImplementation(async () => reply(fixture('not-found'), status));
      await expect(carrier(fetcher).track({ number: DELIVERED })).rejects.toMatchObject({ kind });
      await expect(carrier(fetcher).recognize!(DELIVERED)).rejects.toMatchObject({ kind });
      expect(fetcher).toHaveBeenCalledTimes(4);
    });

  it('tries once more after a failed connection or a gateway timeout, inside the caller’s budget', async () => {
    const delivered = serve('delivered');
    const flaky = vi.fn<typeof fetch>().mockRejectedValueOnce(new TypeError('fetch failed')).mockImplementation(delivered);
    await expect(carrier(flaky).track({ number: DELIVERED })).resolves.toMatchObject({ status: 'delivered' });
    expect(flaky).toHaveBeenCalledTimes(4);
    for (const status of [502, 504]) {
      const gateway = vi.fn<typeof fetch>().mockResolvedValueOnce(reply('<html><body>Gateway Time-out</body></html>', status, 'text/html'))
        .mockImplementation(delivered);
      await expect(carrier(gateway).track({ number: DELIVERED })).resolves.toMatchObject({ status: 'delivered' });
      expect(gateway).toHaveBeenCalledTimes(4);
    }
    const down = vi.fn<typeof fetch>().mockImplementation(async () => reply('<html><body>Gateway Time-out</body></html>', 504, 'text/html'));
    await expect(carrier(down).track({ number: DELIVERED })).rejects.toMatchObject({ kind: 'indeterminate', status: 504 });
    expect(down).toHaveBeenCalledTimes(4);
    const immediate = serve('delivered');
    await expect(carrier(immediate).track({ number: DELIVERED }, { signal: AbortSignal.abort(new Error('cancelled')) })).rejects.toThrow('cancelled');
    await expect(carrier(immediate).track({ number: DELIVERED }, { budgetMs: 0 })).rejects.toMatchObject({ kind: 'budget' });
    expect(immediate).not.toHaveBeenCalled();
    const slow = vi.fn<typeof fetch>((_input, init) => new Promise<Response>((_, reject) => {
      init?.signal?.addEventListener('abort', () => reject(init.signal!.reason), { once: true });
    }));
    await expect(carrier(slow).track({ number: DELIVERED }, { budgetMs: 20.5 }))
      .rejects.toMatchObject({ kind: expect.stringMatching(/^(?:transport|budget)$/) });
    expect(slow.mock.calls.length).toBeLessThanOrEqual(4);
    expect(slow.mock.calls.every(([, init]) => init?.signal?.aborted)).toBe(true);
    // A failed request does not leave the other one running.
    const hanging = vi.fn<typeof fetch>((input, init) => String(input).endsWith('/events')
      ? new Promise<Response>((_, reject) => init?.signal?.addEventListener('abort', () => reject(init.signal!.reason), { once: true }))
      : Promise.resolve(reply(fixture('not-found'), 403)));
    await expect(carrier(hanging).track({ number: DELIVERED })).rejects.toMatchObject({ kind: 'challenge' });
    expect(hanging.mock.calls.every(([, init]) => init?.signal?.aborted)).toBe(true);
    const large = vi.fn<typeof fetch>().mockImplementation(async () => new Response(new Uint8Array(1_000_001)));
    await expect(carrier(large).track({ number: DELIVERED })).rejects.toThrow('unexpectedly large');
  });

  it('routes an item filed under Kazpost to the adapter', async () => {
    const fetcher = serve('delivered');
    const answer = await createTracker({ fetcher, providers: [], env: {} }).track({ number: DELIVERED, carrier: 'kazpost' }, { budgetMs: 3000 });
    expect(answer).toMatchObject({ carrier: 'kazpost', source: 'kazpost', result: { current_stage: 'delivered' } });
    expect(fetcher.mock.calls.every(([url]) => String(url).startsWith(KAZPOST_TRACKING_API))).toBe(true);
  });

  it('is asked about Kazakh S10 codes, which detection leaves with the postal fallback, and reads both page addresses', () => {
    expect(detectCarrierMatch(DELIVERED)).toMatchObject({ carrier: 'intl-post', confidence: 'high' });
    expect(recognitionAskedCarriers(DELIVERED)[0]).toBe('kazpost');
    expect(recognitionAskedCarriers('ZZ000000015KZ')).not.toContain('kazpost');
    expect(detectCarrierMatch('DQ999999987KZ')).toMatchObject({ carrier: 'kazpost', confidence: 'high' });
    expect(recognitionAskedCarriers(INBOUND)).not.toContain('kazpost');
    for (const link of [`https://post.kz/services/postal/${DELIVERED}`, `https://www.post.kz/services/postal/${DELIVERED}/`,
      `https://post.kz/mail/search/track/${DELIVERED}/detail`]) {
      expect(parseTrackingInput(link)).toMatchObject({ trackingNumber: DELIVERED, carrier: 'kazpost', source: 'link' });
    }
  });
});

describe('Kazpost status vocabulary', () => {
  it('maps every code it recorded to the stage recorded for it, and drops the codes the page hides', () => {
    for (const entry of statuses.entries) {
      // An entry without a code is a provider's words for a scan, which the shared rules stage.
      if (!entry.code) continue;
      const wording = 'wording' in entry && entry.wording ? normalizeStatusWording(entry.wording) : 'synthetic wording';
      if ('stage' in entry) {
        expect(kazpostStage(entry.code), entry.code).toBe(entry.stage);
        expect(statusMap.stage(entry.code, wording), entry.code).toBe(entry.stage);
        expect(statusMapAnswer({ carrier: 'kazpost', providerCode: entry.code, description: wording }), entry.code)
          .toEqual({ kind: 'mapped', stage: entry.stage });
        expect(isHiddenKazpostCode(entry.code), entry.code).toBe(false);
        continue;
      }
      expect(statusMap.stage(entry.code, wording), entry.code).toBeUndefined();
      // A code the page shows without a stage is a gap; one it hides never reaches a result.
      if (kazpostWording(entry.code) !== undefined) {
        expect(statusMapAnswer({ carrier: 'kazpost', providerCode: entry.code, description: wording }), entry.code)
          .toMatchObject({ kind: 'intentional_gap' });
      } else {
        expect(isHiddenKazpostCode(entry.code), entry.code).toBe(true);
      }
    }
    // A code only the page's translations word.
    expect([kazpostWording('NONDLV_S'), kazpostStage('NONDLV_S'), kazpostStage('EMI_O')]).toEqual(['Ожидает получателя в пункте выдачи', 'ready_for_pickup', 'delivered']);
    // Delivered to the pickup point is not a delivery.
    expect(kazpostStage('Delivered')).toBe('ready_for_pickup');
    for (const code of ['constructor', 'toString', '__proto__', 'dpay', 'SAMPLE']) {
      expect(kazpostStage(code), code).toBeUndefined();
      expect(kazpostWording(code), code).toBeUndefined();
    }
    expect(statusMap.stage(null, 'вручено')).toBeUndefined();
    for (const code of ['Act', 'Act_S', 'New_act_B', 'DLV_UNDO', 'ISSPAY_UNDO_I', 'TRN', 'PRC_I', 'EXCLUDE']) expect(isHiddenKazpostCode(code), code).toBe(true);
    for (const code of ['DLV', 'PRC', 'DLV_HAND', 'Registered', 'SAMPLE']) expect(isHiddenKazpostCode(code), code).toBe(false);
  });
});
