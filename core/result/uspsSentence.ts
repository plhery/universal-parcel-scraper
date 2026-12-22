/**
 * USPS's scans as forwarders and platforms copy them: USPS's label, then the sentence its site explains it with, "On the
 * Way, Departed USPS Facility -> Your item departed our USPS facility in EXAMPLE CITY, NY 10001 on December 12, 2026 at
 * 12:05 pm. The item is currently in transit to the destination."
 */
import type { CarrierEvent, CarrierResult } from './index.js';

// A sentence that only repeats the label with the scan's place and clock, or says that the parcel moves on. One that
// adds something, such as where to collect the parcel or the next attempt, is no such sentence.
const EXPLAINED = new RegExp(String.raw`^(\S[^\n]{1,158}?)\s+->\s+((?:your item (?:arrived|departed|was accepted|was delivered|is out for delivery|`
  + String.raw`has been dispatched|was processed|has been processed)\b|your package is moving within the\b|a shipping label has been prepared\b)[^\n]+)$`, 'i');
const ADDS = /\bpick(?:ed )?up\b|\bnext business day\b/i;
// USPS's heading over the label of a parcel on its way.
const HEADING = /^on the way,?\s+(?=\S)/i;
const TOWN = String.raw`[A-Z][A-Z .'&-]*, [A-Z]{2}(?: \d{5})?`;
const FACILITY = String.raw`[A-Z][A-Z .'&-]* CENTER`;
// A place some copies put before the label: "EXAMPLE CITY, NY 10001, Delivered, In/At Mailbox".
const PLACE_FIRST = new RegExp(String.raw`^(${TOWN}|${FACILITY}), (?=[A-Z][a-z]|USPS )`);
const PLACE_IN_SENTENCE = new RegExp(String.raw`\b(?:in|at our) (?:(${TOWN}|${FACILITY})(?= \d{5}\b| on [A-Z][a-z]| origin| destination|\.)|([A-Z][A-Z ]{2,40})(?=\.$))`);
const COUNTRY_ALONE = /^(?:usa?|united states)?$/i;

/** What a copied USPS scan shows: its label, with the place its sentence names when the scan has none. None for any other wording. */
export function uspsLabelled(description: string, location: string): { description: string; location: string } | undefined {
  if (!description.includes('->')) return undefined;
  const read = EXPLAINED.exec(description.trim());
  if (!read || ADDS.test(read[2]!)) return undefined;
  const first = PLACE_FIRST.exec(read[1]!);
  const label = read[1]!.slice(first?.[0].length ?? 0).replace(HEADING, '').trim();
  // "Delivered" alone does not say where the sentence says the parcel was left.
  if (!label || /^delivered$/i.test(label)) return undefined;
  const named = PLACE_IN_SENTENCE.exec(read[2]!);
  const place = COUNTRY_ALONE.test(location.trim()) ? first?.[1] ?? named?.[1] ?? named?.[2] : undefined;
  return { description: label, location: place ?? location };
}

/** A direct carrier's answer with each copied USPS scan worded as its label; the whole text stays as the `original_description`. */
export function withUspsLabels(result: CarrierResult): CarrierResult {
  if (!result.events?.some((event) => event.description?.includes('->'))) return result;
  const events = result.events.map((event): CarrierEvent => {
    const read = event.description ? uspsLabelled(event.description, event.location ?? '') : undefined;
    return read ? { ...event, description: read.description, ...(read.location ? { location: read.location } : {}),
      original_description: event.original_description ?? event.description! } : event;
  });
  const status = result.last_status_text ? uspsLabelled(result.last_status_text, '')?.description : undefined;
  return { ...result, events, ...(status ? { last_status_text: status } : {}) };
}
