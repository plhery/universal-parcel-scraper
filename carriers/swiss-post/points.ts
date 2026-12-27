/**
 * Swiss Post's My Post 24 terminals and My Post Service (PickPost) points, as its location search
 * lists them ([points.json](points.json), built by `scripts/generate-swiss-post-points.mjs`). A
 * scan names a point in its own word order, without the network's name, as "Zürich City PickMup"
 * for the listed "PickMup Zürich City", and gives the postcode the listed name carries.
 */
import { dayHours, pickupHours, type DayHours, type PickupHours } from '../../core/result/pickupHours.js';
import points from './points.json' with { type: 'json' };

/** The words naming Swiss Post's networks rather than the place. */
const NETWORK = /\b(?:my\s*post\s*24|my\s*post\s*service|pickpost)\b/g;
/** A postcode, or the former tracker's six-digit site number. */
const NUMBER = /^(?:\d{4}|\d{6})$/;

/** A name's words, without the network's name or a postcode, in a fixed order. */
function nameKey(name: string): string {
  return name.normalize('NFC').toLocaleLowerCase('de-CH').replace(NETWORK, ' ')
    .split(/[^\p{L}\p{N}]+/u).filter((word) => word && !NUMBER.test(word)).sort().join(' ');
}

let index: Map<string, (readonly string[])[]> | undefined;

function pointsByName(): Map<string, (readonly string[])[]> {
  if (index) return index;
  index = new Map();
  for (const point of points as readonly (readonly string[])[]) {
    const key = nameKey(point[0]!);
    index.set(key, [...(index.get(key) ?? []), point]);
  }
  return index;
}

/**
 * The point a scan's place names, its name and postcode ("Zürich City PickMup 8001"): the listed
 * name, then its street and its postcode and town on the following lines. The postcode is the one
 * the listed name carries or the address's; one point must match. Else the scan's place as it is.
 */
export function swissPostPoint(place: string): string {
  const [, name = place, postcode] = /^(.*\S)\s+(\d{4})$/.exec(place) ?? [];
  const named = pointsByName().get(nameKey(name)) ?? [];
  const found = named.filter(([listed, , zip]) => !postcode || zip === postcode || listed!.split(' ').includes(postcode));
  if (found.length !== 1) return place;
  return written(found[0]!);
}

/** A listed point's name, then its street and its postcode and town on the following lines. */
const written = ([listed, street, zip, town]: readonly string[]): string => `${listed}\n${street}\n${zip} ${town}`;

/** The location search's id of the point `swissPostPoint` found, or undefined for a place it left as the scan has it. */
export function swissPostPointId(point: string): string | undefined {
  return (points as readonly (readonly string[])[]).find((listed) => written(listed) === point)?.[4];
}

/** The location search's own page of a point, as its website asks for it. */
export const swissPostPointUrl = (id: string): string => `https://places.post.ch/StandortSuche/StaoCacheServiceV2/api/v1/Poi?id=${id}`;

const ZONE = 'Europe/Zurich';

/**
 * When a point is open, day by day for the two weeks the location search works out, holidays and changed hours
 * included. A day it leaves out in between is closed, as its page says. A point with several counters tells none.
 */
export function swissPostHours(xml: string, id: string, now = Date.now()): PickupHours | null {
  const counters = [...xml.matchAll(/<Counter\b[^>]*>(.*?)<\/Counter>/gs)];
  if (/<POI\b[^>]*\bId="([^"]*)"/.exec(xml)?.[1] !== id || counters.length !== 1) return null;
  const told = new Map<string, DayHours>();
  for (const [, day] of counters[0]![1]!.matchAll(/<CalculatedOpeningHours>(.*?)<\/CalculatedOpeningHours>/gs)) {
    const date = /<Date>(\d{4}-\d{2}-\d{2})<\/Date>/.exec(day!)?.[1];
    const time = (name: string, slice: string) => new RegExp(`<${name}>([\\d:]+)(?:\\.0+)?</${name}>`).exec(slice)?.[1];
    const hours = dayHours([...day!.matchAll(/<TimeSlice>(.*?)<\/TimeSlice>/gs)].map(([, slice]) => [time('TimeFrom', slice!), time('TimeUntil', slice!)] as const));
    if (!date || !hours || told.has(date)) return null;
    told.set(date, hours);
  }
  const today = new Intl.DateTimeFormat('en-CA', { timeZone: ZONE }).format(now);
  const last = [...told.keys()].sort().at(-1) ?? '';
  const days: Record<string, DayHours> = {};
  for (let day = new Date(today); day.toISOString().slice(0, 10) <= last && Object.keys(days).length < 31; day = new Date(day.getTime() + 86_400_000)) {
    const date = day.toISOString().slice(0, 10);
    days[date] = told.get(date) ?? [];
  }
  return pickupHours({ time_zone: ZONE, read_at: new Date(now).toISOString(), days });
}
