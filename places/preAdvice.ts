/**
 * A USPS shipping partner's rows written ahead of the parcel. A partner that brings a line's parcels to USPS
 * sends USPS its pickup, its facility's arrival and its departure at set intervals once the line books the
 * parcel, while the parcel is still at its origin; its real arrival comes days later, after the flight, at the
 * same town's facility. Relays copy those rows as they copy USPS's. Such a row is the partner's pre-advice:
 * registered, so it neither moves the parcel nor places it where it is not yet.
 */
import type { CarrierEvent, CarrierResult } from '../core/result/index.js';
import { clocks, reading } from '../core/result/registration.js';
import { placesForEvents } from './index.js';

// The partner's pickup, or its facility's arrival or departure, as USPS words them, with or without "USPS Awaiting Item".
const PARTNER_ROW = /\b(?:picked up by (?:a )?shipping partner|(arrived|departed)(?: at)?(?: a)? shipping partner facility)\b/;
// Another carrier's partner (GOFO's "Picked up by Shipping Partner, GOFO Awaiting Item") is not USPS's.
const AWAITING = /\b(\w+) awaiting item\b/;
const MOVED = new Set(['accepted', 'in_transit']);
// Scans that record the parcel or its papers: they place it nowhere.
const PAPERWORK = new Set(['registered', 'pending', 'customs']);
// The least time from the partner's departure to its real arrival at the same town: the flight and the import.
const RETURN_MIN_MS = 12 * 3_600_000;

type Kind = 'pickup' | 'arrived' | 'departed';

function partnerKind(event: CarrierEvent): Kind | null {
  const wording = (event.description ?? '').toLowerCase().replace(/\s+/g, ' ');
  const match = PARTNER_ROW.exec(wording);
  if (!match) return null;
  const awaiting = AWAITING.exec(wording)?.[1];
  if (awaiting && awaiting !== 'usps') return null;
  return (match[1] as Kind | undefined) ?? 'pickup';
}

/** The town a row names before its state and postcode: "GRAPEVINE, TX 76051" and "GRAPEVINE,TX" are one. */
function town(event: CarrierEvent): string {
  return (event.location ?? '').split(',')[0]!.trim().toLowerCase().replace(/\s+/g, ' ');
}

/**
 * A USPS partner's pickup, arrival or departure read as the partner's pre-advice, registered, when a later scan
 * shows the parcel had not reached it: the partner arrives at the town's facility again at least 12 hours after
 * leaving it (the real arrival), or a later scan places the parcel in another country while the row is in the
 * parcel's destination, or, with no destination given, before the parcel comes back to the row's country. Its
 * stage comes from this reading of the carrier's sequence, so its source is `carrier_map`.
 */
export function readPartnerPreAdvice(carrier: string | null | undefined, result: CarrierResult): CarrierResult {
  const events = result.events ?? [];
  const kinds = events.map((event) => partnerKind(event));
  const read = events.map(reading);
  const at = clocks(events);
  const partners = events.flatMap((_, index) => kinds[index] && at[index] !== null && MOVED.has(read[index] ?? '') ? [index] : []);
  if (!partners.length) return result;
  const ahead = new Set<number>();
  for (const departure of partners) {
    const place = town(events[departure]!);
    if (kinds[departure] !== 'departed' || !place) continue;
    const returned = partners.some((arrival) => kinds[arrival] === 'arrived' && town(events[arrival]!) === place
      && at[arrival]! - at[departure]! >= RETURN_MIN_MS);
    if (!returned) continue;
    for (const index of partners) if (town(events[index]!) === place && at[index]! <= at[departure]!) ahead.add(index);
  }
  if (partners.some((index) => !ahead.has(index))) {
    const order = events.flatMap((_, index) => at[index] === null ? [] : [index]).sort((left, right) => at[left]! - at[right]!);
    const places = placesForEvents(order.map((index) => events[index]!.location), {
      destinationCountry: result.destination_country ?? null, carriers: carrier ? [carrier] : [],
    });
    const country = new Map(order.map((index, position) => [index, places[position]?.country ?? null]));
    // The scans that place the parcel: not the partner's rows, nor paperwork.
    const placing = order.filter((index) => kinds[index] === null && read[index] !== null && !PAPERWORK.has(read[index]!)
      && country.get(index) !== null);
    for (const index of partners) {
      const home = country.get(index);
      if (ahead.has(index) || !home) continue;
      const away = placing.find((other) => at[other]! > at[index]! && country.get(other) !== home);
      if (away === undefined) continue;
      const back = placing.some((other) => at[other]! > at[away]! && country.get(other) === home);
      if (result.destination_country === home || (!result.destination_country && back)) ahead.add(index);
    }
  }
  if (!ahead.size) return result;
  return {
    ...result,
    events: events.map((event, index) => ahead.has(index) ? { ...event, stage: 'registered', stage_source: 'carrier_map' } : event),
  };
}
