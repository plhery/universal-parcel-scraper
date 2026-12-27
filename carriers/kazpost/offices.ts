import { SchemaError } from '../../core/errors/index.js';
import { dayHours, pickupHours, type DayHours, type PickupHours } from '../../core/result/pickupHours.js';
import { clean } from '../../core/transport/index.js';
import { isRecord } from '../../core/types.js';
import { PROVIDER } from './parser.js';

/** The finder behind post.kz's map of offices, asked by an office's name. */
export const KAZPOST_OFFICES = 'https://post.kz/mail-app/api/public/find_dep';
/** Kazakhstan's one clock. */
const ZONE = 'Asia/Almaty';

export interface KazpostOffice { name: string; index: string; house: string; schedule: string }

// The tracker and the finder space a name differently: "ГОПС - 8 г. Караганда", "ГОПС -8 г.Караганда".
const plain = (name: string) => name.replace(/\s+/g, '').toLowerCase();

/** The offices of the finder's answer that are open to the public: a few in use are closed by their description alone, "временно закрыт". */
export function kazpostOffices(answer: unknown): KazpostOffice[] {
  if (!Array.isArray(answer)) throw new SchemaError(PROVIDER, 'Kazpost\'s office finder returned something else than a list');
  return answer.filter(isRecord).filter((office) => String(office.status) === '1' && !/закрыт/i.test(clean(office.status_desc, 160))).map((office) => ({
    name: clean(office.name, 160), index: clean(office.index, 16), house: /^\d+/.exec(clean(office.house, 20))?.[0] ?? '', schedule: clean(office.schedule, 300) }));
}

/**
 * The office a pickup point names, of those the finder gave for that name. Villages share names, so its postcode has to
 * be the one of the point, or, when the scan gave none, its house number.
 */
export function officeOf(point: string, offices: readonly KazpostOffice[]): KazpostOffice | null {
  const [name = '', address = ''] = point.split('\n');
  const [, postcode] = /, (\d{6})$/.exec(address) ?? [];
  const [, house] = /(?:^|[\s,])(?:дом|здание|сооружение|строение|д\.)\s*(\d+)[^,]*(?:, \d{6})?$/i.exec(address) ?? [];
  const found = offices.filter((office) => plain(office.name) === plain(name)
    && (postcode ? office.index === postcode : Boolean(house) && office.house === house));
  return found.length === 1 ? found[0]! : null;
}

const DAYS = ['пн', 'вт', 'ср', 'чт', 'пт', 'сб', 'вс'];
const TOKENS = [
  ['day', /^(?:пн|вт|ср|чт|пт|сб|вс)(?![а-я])/],
  ['time', /^\d{1,2}:\d{2}(?!\d)/],
  ['to', /^(?:[-–—]|до(?![а-я]))/],
  ['daily', /^ежедневно(?![а-я])/],
  ['always', /^круглосуточно(?![а-я])/],
  ['closed', /^выходн(?:ой|ые)(?![а-я])/],
  ['unbroken', /^без (?:обеда|перерыва)(?![а-я])/],
  ['break', /^(?:обед|перерыв)(?![а-я])/],
  // An office that only hands items out that day is open to whoever collects one.
  ['', /^(?:[\s,;:.]+|\(только выдача\))/],
] as const;

function tokens(text: string): { kind: string; text: string }[] | null {
  const read: { kind: string; text: string }[] = [];
  for (let rest = text; rest;) {
    const match = TOKENS.map(([kind, pattern]) => ({ kind, text: pattern.exec(rest)?.[0] ?? '' })).find((token) => token.text);
    if (!match) return null;
    if (match.kind) read.push(match);
    rest = rest.slice(match.text.length);
  }
  return read;
}

/**
 * The week of a schedule such as "пн-пт 09:00-18:00 обед 13:00-14:00 сб 09:00-14:00 вс - выходной". A break belongs to
 * the days before it. Anything that can't be read as a whole tells nothing.
 */
export function kazpostWeek(schedule: string): (DayHours | null)[] | null {
  const read = tokens(schedule.toLowerCase());
  if (!read?.length) return null;
  const all = [0, 1, 2, 3, 4, 5, 6];
  const week = all.map((): DayHours | null | undefined => undefined);
  let at = 0;
  const next = (...kinds: string[]) => (kinds.every((kind, index) => read[at + index]?.kind === kind) ? read.slice(at, at += kinds.length).map((token) => token.text) : null);
  // The groups of days whose hours no word on a break has followed yet.
  let open = 0;
  while (at < read.length) {
    const days: number[] = [];
    if (next('always')) {
      if (at < read.length || week.some((day) => day !== undefined)) return null;
      return all.map(() => [['00:00', '24:00']]);
    }
    if (next('daily')) days.push(...all);
    else {
      for (;;) {
        const range = next('day', 'to', 'day');
        const [from, until] = (range ? [range[0]!, range[2]!] : [next('day')?.[0], undefined]).map((day) => DAYS.indexOf(day ?? ''));
        if (from === undefined || from < 0) break;
        if (range && until! <= from) return null;
        days.push(...all.slice(from, (range ? until! : from) + 1));
      }
    }
    if (!days.length || new Set(days).size !== days.length || days.some((day) => week[day] !== undefined)) return null;
    next('to');
    let hours: DayHours | null = [];
    if (!next('closed')) {
      const times = next('time', 'to', 'time');
      if (!times) return null;
      const pause = next('break', 'time', 'to', 'time');
      // One break after two groups of days may be the last one's or both's.
      if (pause && open) return null;
      if (!pause && !next('unbroken')) open += 1;
      hours = dayHours(pause ? [[times[0], pause[1]], [pause[3], times[2]]] : [[times[0], times[2]]]);
      if (!hours) return null;
    }
    for (const day of days) week[day] = hours;
  }
  return week.map((day) => day ?? null);
}

export function kazpostOfficeHours({ schedule }: KazpostOffice, now: Date): PickupHours | null {
  const week = kazpostWeek(schedule);
  return week && pickupHours({ time_zone: ZONE, read_at: now.toISOString(), week });
}
