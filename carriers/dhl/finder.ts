/** When a branch or Packstation is open, from the finder DHL's tracking page links it to (`dhl-standorte-finden`). */
import type { CarrierResult } from '../../core/result/index.js';
import { dayHours, pickupHours, type DayHours, type PickupHours } from '../../core/result/pickupHours.js';
import { PointDirectory, withPointAddress } from '../../core/runner/pointDirectory.js';
import { fetchBounded, parseJsonBytes, userAgentOf } from '../../core/transport/index.js';
import { isRecord } from '../../core/types.js';
import { clean, PROVIDER } from './record.js';

export const DHL_FINDER = 'https://www.dhl.de/int-postfinder/webservice/rest/v1/nearbySearch';
const MAX_BYTES = 500_000;
/** The places asked around a branch's address: the branch itself and what stands nearest to it, letter boxes included. */
const NEAREST = 15;
const WEEKDAYS = [1, 2, 3, 4, 5, 6, 7];
/** The types that hand out parcels over a counter. The finder also lists letter boxes and stamp sellers. */
const BRANCHES: ReadonlySet<string> = new Set(['RETAIL_OUTLET', 'PAKETSHOP', 'POSTBANK_FINANCE_CENTER']);
/** The hours of a branch and of a Packstation. The rest are the last times to hand in a letter or a parcel. */
const OPEN: ReadonlySet<string> = new Set(['OPENINGHOUR', 'ACCESS_TIME']);
/** What the finder writes in place of a time on a public holiday. */
const HOLIDAY = 'holiday';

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

/** A place's own remark, which can change its hours: a strike's, or Christmas opening times. */
const remarked = (facts: Map<unknown, unknown>): boolean => [...facts].some(([type, content]) => /^(?:christmas|strike)Hint/.test(String(type)) && clean(content) !== '');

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
  const facts = new Map((Array.isArray(place.pfOtherinfos) ? place.pfOtherinfos : []).filter(isRecord).map(({ type, content }) => [type, content]));
  const inService = facts.get('packstation_betriebsstatus');
  // A place that opens again later than tomorrow, or on no day, is shut for a time.
  if (remarked(facts) || facts.get('nextAction_day') === 'future' || (typeof inService === 'string' && inService !== 'in Betrieb')) return null;
  const times = place.pfTimeinfos.filter(isRecord).filter(({ type }) => OPEN.has(String(type)));
  const week = WEEKDAYS.map((weekday): DayHours | null => {
    const spans = times.filter((time) => time.weekday === weekday);
    return dayHours(spans.filter((span) => span.timeFrom !== HOLIDAY && span.timeTo !== HOLIDAY).map((span) => [span.timeFrom, span.timeTo]));
  });
  // A day without a time is one the place is closed, unless it has none on any.
  return week.some((day) => day?.length) ? pickupHours({ time_zone: 'Europe/Berlin', read_at: readAt.toISOString(), week }) : null;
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
