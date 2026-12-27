import type { CarrierResult } from '../../core/result/index.js';
import { lastMovement } from '../../core/result/pickup.js';
import { dayHours, pickupHours, type DayHours, type PickupHours } from '../../core/result/pickupHours.js';
import { clean } from '../../core/transport/index.js';
import { isRecord } from '../../core/types.js';
import { russianPostcodeZone } from './clock.js';

/** The read behind the website's page of one post office, asked by the office's postcode. */
export const RUSSIAN_POST_OFFICE_ENDPOINT = 'https://www.pochta.ru/suggestions/v2/postoffices.get-office-with-historic-load';

export function russianPostOfficeUrl(postcode: string, now: Date): string {
  // The page sends the reader's clock, without which the read refuses to answer. It picks the busy hours shown.
  return `${RUSSIAN_POST_OFFICE_ENDPOINT}?${new URLSearchParams({ postalCode: postcode, localDateTime: now.toISOString().slice(0, 19) })}`;
}

export interface RussianPostOffice { postcode: string; city: string }

/** The office an item waits at, or was collected from, by the postcode and town of the scan that put it there. */
export function waitingOffice(result: CarrierResult): RussianPostOffice | null {
  const events = result.events ?? [];
  const collected = result.current_stage === 'delivered' && lastMovement(events) === 'ready_for_pickup';
  if (result.current_stage !== 'ready_for_pickup' && !collected) return null;
  const [, city, postcode] = /^(.+), (\d{6})(?:, |$)/.exec(events.find((event) => event.stage === 'ready_for_pickup')?.location ?? '') ?? [];
  return city && postcode ? { postcode, city } : null;
}

/** The office as its page heads it, then its street, postcode and town. An unknown postcode is answered with an empty object. */
export function russianPostOfficeAddress(payload: unknown, { postcode, city }: RussianPostOffice): string | null {
  const office = isRecord(payload) && isRecord(payload.office) ? payload.office : null;
  const street = clean(office?.addressSource, 160);
  return office?.postalCode === postcode && street ? `Почтовое отделение № ${postcode}\n${street}\n${postcode} ${city}` : null;
}

const WEEKEND = [[6, 'worksOnSaturdays'], [7, 'worksOnSundays']] as const;

/** One weekday's openings, its breaks taken out. A day off stands in the list without times; one that is missing is not told. */
function weekday(entries: readonly unknown[], id: number): DayHours | null {
  const found = entries.filter(isRecord).filter((entry) => entry.weekDayId === id);
  const [day] = found;
  if (!day || found.length > 1) return null;
  const { beginWorkTime: opens, endWorkTime: closes } = day;
  const lunches = day.lunches ?? [];
  if (!Array.isArray(lunches) || !lunches.every(isRecord)) return null;
  if (opens === undefined && closes === undefined) return lunches.length ? null : [];
  const edges = [opens, ...lunches.flatMap(({ beginLunchTime, endLunchTime }) => [beginLunchTime, endLunchTime]), closes];
  return dayHours(edges.flatMap((from, index): [unknown, unknown][] => (index % 2 ? [] : [[from, edges[index + 1]]])));
}

/** When the office is open, on the clock of its region. A closed office, or a weekend its two marks contradict, tells nothing. */
export function russianPostOfficeHours(payload: unknown, { postcode }: RussianPostOffice, now: Date): PickupHours | null {
  const office = isRecord(payload) && isRecord(payload.office) ? payload.office : null;
  if (!office || office.postalCode !== postcode || office.closed || office.temporaryClosed || !Array.isArray(office.workingHours)) return null;
  const entries = office.workingHours;
  const week = [1, 2, 3, 4, 5, 6, 7].map((id) => weekday(entries, id));
  for (const [id, mark] of WEEKEND) {
    if (typeof office[mark] === 'boolean' && office[mark] !== Boolean(week[id - 1]?.length)) week[id - 1] = null;
  }
  return pickupHours({ time_zone: russianPostcodeZone(postcode), read_at: now.toISOString(), week });
}
