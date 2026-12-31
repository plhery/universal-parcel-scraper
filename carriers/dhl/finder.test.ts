import { describe, expect, it, vi } from 'vitest';
import type { CarrierResult } from '../../core/result/index.js';
import { DHL_FINDER, DhlFinder, finderHours } from './finder.js';

const READ_AT = new Date('2026-08-12T10:00:00Z');
const STATION = 'Packstation 999\nTeststraße 9, 99999 Teststadt';
const BRANCH = 'Filiale\nTeststraße 9, 99999 Teststadt';
const DAY = [['09:00', '18:30']], SATURDAY = [['09:00', '13:00']];
const time = (weekday: unknown, timeFrom: unknown, timeTo: unknown, type = 'OPENINGHOUR') => ({ type, timeFrom, timeTo, weekday, openTodayType: true });

/** A place as DHL's finder describes it. A branch comes with the last times to hand in a parcel too. */
const place = (changes: Record<string, unknown> = {}) => ({ zipCode: '99999', city: 'Teststadt', street: 'Teststr.', houseNo: '9', locationType: 'RETAIL_OUTLET',
  locationName: 'Testkiosk', primaryKeyZipRegion: '501', pfOtherinfos: [{ type: 'christmasHintDE', content: ' ' }, { type: 'nextAction_day', content: 'tomorrow' }],
  pfTimeinfos: [...[1, 2, 3, 4, 5].flatMap((day) => [time(day, '00:00', '16:55', 'CLOSURE_TIME_PAKET'), time(day, '09:00', '18:30')]), time(6, '09:00', '13:00')], ...changes });
const station = (changes: Record<string, unknown> = {}) => place({ locationType: 'PACKSTATION', primaryKeyZipRegion: '999',
  pfOtherinfos: [{ type: 'packstation_betriebsstatus', content: 'in Betrieb' }], pfTimeinfos: [1, 2, 3, 4, 5, 6, 7].map((day) => time(day, '00:00', '24:00', 'ACCESS_TIME')), ...changes });
const at = (point: string, ...pfLocations: unknown[]) => finderHours({ pfLocations }, point, READ_AT);
const week = (changes: Record<string, unknown>) => at(BRANCH, place(changes))?.week;

describe('the hours DHL’s finder gives', () => {
  it('are those of the branch or Packstation the point names, a day without any being closed', () => {
    expect(at(BRANCH, place())).toEqual({ time_zone: 'Europe/Berlin', read_at: '2026-08-12T10:00:00Z', week: [DAY, DAY, DAY, DAY, DAY, SATURDAY, []] });
    expect(at(STATION, station())?.week).toEqual(Array(7).fill([['00:00', '24:00']]));
    expect(at('Testkiosk\nTestStrasse 9, 99999 Teststadt', place({ locationType: 'PAKETSHOP' }), station({ pfTimeinfos: [] }))?.week).toHaveLength(7);
  });

  it('are none for another place, or for two at one address', () => {
    for (const other of [{ zipCode: '99998' }, { houseNo: '9a' }, { street: 'Altweg' }, { locationType: 'SELLING_POINT' }]) expect(at(BRANCH, place(other))).toBeNull();
    expect(at(STATION, station({ primaryKeyZipRegion: '998' }))).toBeNull();
    expect(at(STATION, place({ primaryKeyZipRegion: '999' }))).toBeNull();
    expect(at(BRANCH, place(), place({ locationType: 'PAKETSHOP' }))).toBeNull();
  });

  it('keep a lunch break, a day of leave closed, and leave a time that can’t be read untold', () => {
    const times = [time(1, '14:00', '18:00'), time(1, '09:00', '12:30'), time(2, 'holiday', 'holiday'), time(3, '09:00', '18:30'), time(4, '9 Uhr', '18:30')];
    expect(week({ pfTimeinfos: times })).toEqual([[['09:00', '12:30'], ['14:00', '18:00']], [], DAY, null, [], [], []]);
  });

  it('have the end of a night on the day it falls on', () => {
    const night = (weekday: number) => [time(weekday, '00:00', '02:00'), time(weekday, '18:00', '24:00')];
    const [EVENING, NIGHT] = [['18:00', '24:00'], ['00:00', '02:00']];
    const weekend = [time(4, '18:00', '23:00'), ...night(5), ...night(6)];
    expect(week({ pfTimeinfos: weekend })).toEqual([[], [], [], [['18:00', '23:00']], [EVENING], [NIGHT, EVENING], [NIGHT]]);
    expect(week({ pfTimeinfos: [time(1, '09:00', '18:30'), ...night(7)] })).toEqual([[NIGHT, ...DAY], [], [], [], [], [], [EVENING]]);
    // A Friday a remark closes has no night either.
    expect(week({ pfTimeinfos: weekend, pfOtherinfos: [{ type: 'strikeHintDE', content: 'Geschlossen am 14.08.' }] })?.slice(4)).toEqual([[EVENING], [EVENING], [NIGHT]]);
    // Open without a break from Monday to Wednesday.
    expect(week({ pfTimeinfos: [time(1, '06:00', '24:00'), time(2, '00:00', '24:00'), time(3, '00:00', '22:00')] })?.slice(0, 3)).toEqual([[['06:00', '24:00']], [['00:00', '24:00']], [['00:00', '22:00']]]);
  });

  it('have the days a remark closes the place on beside the ordinary week', () => {
    const hinted = (content: string, readAt: string, other = content) => finderHours({ pfLocations: [place({ pfOtherinfos: [
      { type: 'christmasHintDE', content: ' ' }, { type: 'strikeHintDE', content }, { type: 'strikeHintEN', content: other }] })] }, BRANCH, new Date(readAt));
    const ordinary = [DAY, DAY, DAY, DAY, DAY, SATURDAY, []];
    for (const readAt of ['2026-12-30T09:00:00Z', '2027-01-02T09:00:00Z']) {
      expect(hinted('Geschlossen am 01.01.', readAt, 'Closed on 01.01.')).toMatchObject({ week: ordinary, days: { '2027-01-01': [] } });
    }
    expect(hinted('Geschlossen am 24.12., 25.12. und 26.12.', '2026-12-22T09:00:00Z')?.days).toEqual({ '2026-12-24': [], '2026-12-25': [], '2026-12-26': [] });
    // A second remark of one kind counts too.
    const both = (first: string, second: string) => finderHours({ pfLocations: [place({ pfOtherinfos: [first, second].map((content) => ({ type: 'strikeHintDE', content })) })] },
      BRANCH, new Date('2026-12-30T09:00:00Z'));
    expect(both('Geschlossen am 01.01.', 'Geschlossen am 06.01.')?.days).toEqual({ '2027-01-01': [], '2027-01-06': [] });
    expect(both('Ein Hinweis', 'Geschlossen am 01.01.')).toBeNull();
    // Any other sentence can change the week.
    for (const other of ['Geschlossen am 24.12. ab 12 Uhr', 'Geschlossen am 24.12. - 02.01.', 'Geschlossen am 31.02.', 'Geöffnet am 24.12.']) {
      expect(hinted(other, '2026-12-22T09:00:00Z')).toBeNull();
      expect(hinted('Geschlossen am 24.12.', '2026-12-22T09:00:00Z', other)).toBeNull();
    }
  });

  it('stand over a weekend or a leave the week shows, not when the place opens again on another day', () => {
    const read = (readAt: string, openFrom: string, times?: unknown[], remark = ' ') => finderHours({ pfLocations: [place({ ...(times && { pfTimeinfos: times }), pfOtherinfos: [
      { type: 'strikeHintDE', content: remark }, { type: 'nextAction_day', content: 'future' }, { type: 'nextAction_openFrom', content: openFrom }] })] }, BRANCH, new Date(readAt));
    const later = (...asked: [string, string, unknown[]?]) => read(...asked)?.week;
    const [OPEN, CLOSED] = ['2027-01-02T11:30:00Z', '2027-01-02T12:30:00Z']; // A Saturday at 12:30 and 13:30 in Berlin.
    expect(later(CLOSED, '04.01.')).toEqual([DAY, DAY, DAY, DAY, DAY, SATURDAY, []]);
    expect(later('2026-12-31T09:00:00Z', '04.01.', [time(1, '09:00', '18:30'), ...[4, 5, 6].map((day) => time(day, 'holiday', 'holiday'))])).toEqual([DAY, [], [], [], [], [], []]);
    expect(later(CLOSED, '09.01.', [time(6, '09:00', '13:00')])).toEqual([[], [], [], [], [], SATURDAY, []]);
    // The finder counts a day its own remark closes.
    expect(read('2026-12-30T09:00:00Z', '01.01.', [time(5, '09:00', '18:30')], 'Geschlossen am 01.01.')).toMatchObject({ week: [[], [], [], [], DAY, [], []], days: { '2027-01-01': [] } });
    expect(later(OPEN, '04.01.')).toBeUndefined();
    expect(later(CLOSED, '18.01.')).toBeUndefined();
  });

  it('are none while the place is shut, has another remark or gives no time', () => {
    const info = (type: string, content: string) => ({ pfOtherinfos: [{ type, content }] });
    for (const shut of [info('nextAction_day', 'future'), info('strikeHintDE', 'Ein Hinweis'), info('christmasHintDE', 'Andere Zeiten'), { pfTimeinfos: [] }, { pfTimeinfos: null }]) {
      expect(week(shut)).toBeUndefined();
    }
    expect(at(STATION, station(info('packstation_betriebsstatus', 'temporär außer Betrieb')))).toBeNull();
    for (const odd of [null, [], { pfLocations: null }, { pfLocations: ['x', null] }]) expect(finderHours(odd, BRANCH, READ_AT)).toBeNull();
  });
});

describe('a waiting parcel’s place', () => {
  const waiting = (changes: Partial<CarrierResult> = {}): CarrierResult => ({ status: 'out_for_delivery', current_stage: 'ready_for_pickup', pickup_point: STATION, events: [], ...changes });
  const replying = (answer: () => Response | Promise<Response>) => vi.fn<typeof fetch>(async () => answer());

  it('is asked by its number or its address once a day', async () => {
    const fetcher = replying(() => Response.json({ pfLocations: [station()] }));
    const finder = new DhlFinder(fetcher);
    for (let lookup = 0; lookup < 2; lookup += 1) expect(await finder.withHours(waiting(), { leftMs: 5_000 })).toMatchObject({ pickup_point: STATION, pickup_hours: { time_zone: 'Europe/Berlin' } });
    await finder.withHours(waiting({ pickup_point: BRANCH }), { leftMs: 5_000 });
    expect(fetcher.mock.calls.map(([url]) => new URL(String(url as string)))).toMatchObject([{ search: '?address=99999%3A999&maxResults=1' }, { search: '?address=Teststra%C3%9Fe+9%2C+99999+Teststadt&maxResults=15' }]);
    expect(String(fetcher.mock.calls[0]![0] as string)).toContain(DHL_FINDER);
  });

  it('is not asked for a parcel on its way, one without a place, or a place abroad', async () => {
    const fetcher = replying(() => Response.json({}));
    const finder = new DhlFinder(fetcher);
    for (const result of [waiting({ current_stage: 'delivered' }), waiting({ pickup_point: undefined }), waiting({ pickup_point: 'TESTSHOP\n1 RUE TEST\n00000 TESTVILLE' })]) {
      expect(await finder.withHours(result, { leftMs: 5_000 })).toEqual(result);
    }
    expect(fetcher).not.toHaveBeenCalled();
  });

  it('keeps the parcel as it was when the finder fails, and ends with the caller', async () => {
    const failing = [() => new Response('{"errorCode":5}', { status: 500 }), () => new Response('', { status: 503 }), () => new Response('<html>'), () => Promise.reject(new TypeError('fetch failed'))];
    for (const answer of failing) expect(await new DhlFinder(replying(answer)).withHours(waiting(), { leftMs: 5_000 })).toEqual(waiting());
    const caller = new AbortController();
    const leaving = replying(() => { caller.abort(new Error('caller left')); return Promise.reject(new TypeError('aborted')); });
    await expect(new DhlFinder(leaving).withHours(waiting(), { leftMs: 5_000, signal: caller.signal })).rejects.toThrow('caller left');
  });
});
