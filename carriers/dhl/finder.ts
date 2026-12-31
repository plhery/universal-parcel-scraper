/** When a branch or Packstation is open, from the finder DHL's tracking page links it to (`dhl-standorte-finden`). */
import { DateTime } from 'luxon';
import type { CarrierResult } from '../../core/result/index.js';
import { dayHours, pickupHours, type DayHours, type PickupHours } from '../../core/result/pickupHours.js';
import { PointDirectory, withPointAddress } from '../../core/runner/pointDirectory.js';
import { calendarDay } from '../../core/time/index.js';
import { fetchBounded, parseJsonBytes, userAgentOf } from '../../core/transport/index.js';
import { isRecord, type JsonObject } from '../../core/types.js';
import { clean, PROVIDER } from './record.js';

export const DHL_FINDER = 'https://www.dhl.de/int-postfinder/webservice/rest/v1/nearbySearch';
const MAX_BYTES = 500_000;
/** The places asked around a branch's address: the branch itself and what stands nearest to it, letter boxes included. */
const NEAREST = 15;
const ZONE = 'Europe/Berlin';
const WEEKDAYS = [1, 2, 3, 4, 5, 6, 7];
/** The types that hand out parcels over a counter. The finder also lists letter boxes and stamp sellers. */
const BRANCHES: ReadonlySet<string> = new Set(['RETAIL_OUTLET', 'PAKETSHOP', 'POSTBANK_FINANCE_CENTER']);
/** The hours of a branch and of a Packstation. The rest are the last times to hand in a letter or a parcel. */
const OPEN: ReadonlySet<string> = new Set(['OPENINGHOUR', 'ACCESS_TIME']);
/** What the finder writes in place of a time on a day the shop itself is closed, its leave for instance. */
const HOLIDAY = 'holiday';
/** What nearly every branch remarks in the days before a public holiday, in the field for a strike, its ordinary hours unchanged. */
const CLOSED_ON = /^(?:Geschlossen am|Closed on) (\d\d\.\d\d\.(?:(?:, | und | and )\d\d\.\d\d\.)*)$/;

// "Packstation 999\nTeststraße 9, 99999 Teststadt", "Filiale\nTeststraße 9, 99999 Teststadt".
const POINT = /^(.+)\n(.+), (\d{5}) \S.*$/;
const NUMBERED = /^(Packstation|(?:Post)?filiale|(?:DHL )?Paketshop) (\d{1,4})$/i;

/** "Teststraße 9 a" and "Teststr. 9A" are one address. */
const street = (value: string): string => value.toLowerCase().replace(/ß/g, 'ss').replace(/strasse/g, 'str').replace(/[^\p{L}\d]/gu, '');

/** What the finder is asked for a point: a place's own number behind its postcode, else its address. */
function search(point: string): { address: string; places: number } | null {
  const [, name = '', , postcode] = POINT.exec(point) ?? [];
  if (!postcode) return null;
  const number = NUMBERED.exec(name)?.[2];
  return number ? { address: `${postcode}:${number}`, places: 1 } : { address: point.slice(name.length + 1), places: NEAREST };
}

/** The day of a date without its year that is nearest to the moment the finder was read. */
function nearestDay(day: string, month: string, readAt: Date): string | null {
  const away = (date: string) => Math.abs(Date.parse(date) - readAt.getTime());
  return [-1, 0, 1].map((years) => calendarDay(readAt.getUTCFullYear() + years, Number(month), Number(day)))
    .filter((date) => date !== null).sort((left, right) => away(left) - away(right))[0] ?? null;
}

/** The days a place's remarks close it on. Null when one says anything else: a strike, or other hours around Christmas. */
function closedDays(facts: readonly (readonly [type: unknown, content: unknown])[], readAt: Date): Record<string, DayHours> | null {
  const days: Record<string, DayHours> = {};
  for (const [type, content] of facts) {
    const remark = /^(?:christmas|strike)Hint/.test(String(type)) ? clean(content) : '';
    if (!remark) continue;
    const dates = [...(CLOSED_ON.exec(remark)?.[1] ?? '').matchAll(/(\d\d)\.(\d\d)\./g)].map(([, day = '', month = '']) => nearestDay(day, month, readAt));
    if (!dates.length) return null;
    for (const date of dates) {
      if (!date) return null;
      days[date] = [];
    }
  }
  return days;
}

/** The next day the week has a place open, today while it hasn't closed, as the finder writes a date (`04.01.`). */
function nextOpenDay(week: readonly (DayHours | null)[], now: DateTime): string | null {
  for (let away = 0; away <= week.length; away += 1) {
    const day = now.plus({ days: away });
    if (week[day.weekday - 1]?.some(([, until]) => away > 0 || until > now.toFormat('HH:mm'))) return day.toFormat('dd.MM.');
  }
  return null;
}

/** The hours in the finder's reply of the one place the point names, or null when it isn't sure which, or when it is open. */
export function finderHours(reply: unknown, point: string, readAt = new Date()): PickupHours | null {
  const [, name = '', address = '', postcode] = POINT.exec(point) ?? [];
  if (!postcode || !isRecord(reply) || !Array.isArray(reply.pfLocations)) return null;
  const number = NUMBERED.exec(name)?.[2];
  const station = /^Packstation /i.test(name);
  const places = reply.pfLocations.filter(isRecord).filter((place) => {
    const type = clean(place.locationType, 40);
    return (station ? type.startsWith('PACKSTATION') : BRANCHES.has(type)) && place.zipCode === postcode
      && street(`${clean(place.street, 160)} ${clean(place.houseNo, 20)}`) === street(address)
      && (!number || Number(place.primaryKeyZipRegion) === Number(number));
  });
  const [place] = places;
  if (!place || places.length > 1 || !Array.isArray(place.pfTimeinfos)) return null;
  const told = (Array.isArray(place.pfOtherinfos) ? place.pfOtherinfos : []).filter(isRecord).map(({ type, content }) => [type, content] as const);
  const facts = new Map(told);
  const inService = facts.get('packstation_betriebsstatus');
  const days = closedDays(told, readAt);
  if (!days || (typeof inService === 'string' && inService !== 'in Betrieb')) return null;
  const times = place.pfTimeinfos.filter(isRecord).filter(({ type }) => OPEN.has(String(type)));
  // Friday's 18:00 to 02:00 stands as 18:00 to 24:00 and 00:00 to 02:00, both under Friday. The second is Saturday's,
  // and falls away when a remark closes that Friday.
  const isNight = (time: JsonObject) => time.timeFrom === '00:00' && times.some((other) => other !== time && other.weekday === time.weekday && other.timeTo === '24:00');
  const shut = Object.keys(days).map((date) => DateTime.fromISO(date).weekday);
  const dayOf = (time: JsonObject) => isNight(time) ? !shut.includes(Number(time.weekday)) && Number(time.weekday) % 7 + 1 : time.weekday;
  const week = WEEKDAYS.map((weekday): DayHours | null => {
    const spans = times.filter((time) => dayOf(time) === weekday);
    return dayHours(spans.filter((span) => span.timeFrom !== HOLIDAY && span.timeTo !== HOLIDAY).map((span) => [span.timeFrom, span.timeTo]));
  });
  // Shut today and tomorrow, it may only have its weekend or a short leave, which its week shows. Else it is shut for longer.
  const opens = nextOpenDay(week, DateTime.fromJSDate(readAt, { zone: ZONE }));
  if (facts.get('nextAction_day') === 'future' && facts.get('nextAction_openFrom') !== opens) return null;
  // A day without a time is one the place is closed, unless it has none on any.
  return opens ? pickupHours({ time_zone: ZONE, read_at: readAt.toISOString(), week, days }) : null;
}

/** Tells when the place a parcel waits at is open. The history and the place stand without it. */
export class DhlFinder {
  private readonly places = new PointDirectory(async ({ timeoutMs, signal }, point): Promise<PickupHours | null> => {
    const asked = search(point)!;
    const url = `${DHL_FINDER}?${new URLSearchParams({ address: asked.address, maxResults: String(asked.places) })}`;
    const { response, bytes } = await fetchBounded(url, { signal, headers: { Accept: 'application/json', 'User-Agent': userAgentOf(undefined) } },
      { provider: `${PROVIDER} finder`, timeoutMs, maxBytes: MAX_BYTES, allowHttpStatuses: [500], fetcher: this.fetcher });
    // It answers a number it doesn't know with a 500.
    return response.status === 500 ? null : finderHours(parseJsonBytes(bytes, `${PROVIDER} finder`), point);
  });

  constructor(private readonly fetcher?: typeof fetch) {}

  async withHours(result: CarrierResult, limits: { leftMs: number; signal?: AbortSignal }): Promise<CarrierResult> {
    if (!search(result.pickup_point ?? '')) return result;
    let hours: PickupHours | null | undefined;
    const placed = await withPointAddress(result, limits, async (point, request) => {
      hours = await this.places.read(request, point);
      return null;
    });
    return hours ? { ...placed, pickup_hours: hours } : placed;
  }
}
