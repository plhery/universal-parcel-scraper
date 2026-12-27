/**
 * The address and opening hours of the post office an item waits in. A scan names the office alone; anpost.com's public
 * Post Office Locator lists every office with both, under the same name.
 */
import { dayHours, pickupHours, type DayHours, type PickupHours } from '../../core/result/pickupHours.js';
import { cleanScalar } from '../../core/transport/index.js';
import { isRecord } from '../../core/types.js';

const LOCATOR = 'https://apim-anpost-apwebapis.anpost.com/apweb-intservicesapi/v1/StoreLocator/Search';
// The locator takes no name, so it is asked for every post office around the middle of Ireland, in kilometres.
export const AN_POST_OFFICES_URL = `${LOCATOR}?${new URLSearchParams({ radius: '500', userLat: '53.4', userLon: '-7.9', type: 'Post Office' })}`;
/** The key anpost.com's page gives every visitor for its locator. */
export const AN_POST_LOCATOR_KEY = '40d54cd8306f42e890831ef7b46bb4f5'; // gitleaks:allow

const POST_OFFICE = /[\s,]*post office$/i;
const nameOf = (value: unknown): string => cleanScalar(value, 160).replace(POST_OFFICE, '').replace(/[^\p{L}\d]+/gu, ' ').trim().toUpperCase();

/**
 * The one office of the scan's name. The locator adds a town to some names ("Newport Limerick") whose address keeps the
 * short one ("Newport Post Office"), so an office goes by either. No office of that name, or two, is none.
 */
function officeNamed(office: string, offices: unknown): Record<string, unknown> | null {
  const wanted = nameOf(office);
  if (!wanted || !Array.isArray(offices)) return null;
  const found = offices.filter(row => isRecord(row) && row.Type === 'Post Office' && [row.Name, row.Address1].some(name => nameOf(name) === wanted));
  return found.length === 1 ? found[0] as Record<string, unknown> : null;
}

/** The office with its address: the scan's name for it, its street and town, then its Eircode; the name alone without them. */
export function officeWithAddress(office: string, offices: unknown): string {
  const row = officeNamed(office, offices);
  if (!row) return office;
  const lines = [1, 2, 3, 4, 5, 6].map(line => cleanScalar(row[`Address${line}`], 120)).filter(Boolean);
  // The first line repeats the office's name.
  if (lines[0] && (POST_OFFICE.test(lines[0]) || nameOf(lines[0]) === nameOf(row.Name))) lines.shift();
  return lines.length ? [office, lines.join(', '), cleanScalar(row.EirCode, 16)].filter(Boolean).join('\n') : office;
}

const WEEKDAYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
const OPENING = /(\d{1,2}:\d{2})\s*-\s*(\d{1,2}:\d{2})/g;

/**
 * The office's week, "Mon 09:00 - 13:00 14:00 - 17:30; … Sat Closed". A day the locator leaves out, as Sunday often is,
 * lists twice or writes with anything else beside its times, such as a footnote, stays unknown.
 */
export function officeHours(office: string, offices: unknown, readAt: Date): PickupHours | null {
  const days = cleanScalar(officeNamed(office, offices)?.OpeningHours, 600).split(';').map(day => day.trim());
  const week = WEEKDAYS.map((weekday): DayHours | null => {
    const listed = days.filter(day => day.startsWith(`${weekday} `));
    const hours = listed.length === 1 ? listed[0]!.slice(weekday.length).trim() : '';
    if (/^closed$/i.test(hours)) return [];
    return hours && !hours.replace(OPENING, '').trim() ? dayHours([...hours.matchAll(OPENING)].map(([, from, until]) => [from, until])) : null;
  });
  if (!week.some(day => day?.length)) return null;
  return pickupHours({ time_zone: 'Europe/Dublin', read_at: readAt.toISOString(), week });
}
