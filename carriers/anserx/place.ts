import { usStateTimeZone } from '../../core/time/index.js';

/**
 * A scan's place, its postcode a part of its own: "Puebla，72000" is
 * "Puebla, 72000". Scans in a country's network name only its code ("CN").
 */
export function place(raw: string): string {
  const parts = raw.split(/[,，;；]|(?<=\p{L}) (?=\d{4,6}$)/u).map((part) => part.trim().replace(/[\s:：/-]+$/, '')).filter(Boolean);
  return [...new Set(parts)].join(', ');
}

// A town and its postcode, or a US state, before a wording: "Springfield,00000,Delivered", "OR,Out for Delivery".
const LEADING_PLACE = /^(?:[^,，]*\p{L}[,，]\s*\d{5}(?:-\d{4})?|([A-Z]{2}))[,，]\s*(?=\S)/u;

/**
 * A scan of AnserX's own whose place is its country alone ("US"), while its wording opens with the town and postcode,
 * or the state, that such a scan otherwise gives as its place: cut in two, the country kept behind them. Null for any
 * other. It is on Beijing time either way.
 */
export function anserxTownRow(country: string, wording: string): { place: string; wording: string } | null {
  const match = /^[A-Z]{2}$/.test(country) ? LEADING_PLACE.exec(wording) : null;
  if (!match || match[1] && !(country === 'US' && usStateTimeZone(match[1]))) return null;
  return { place: place(`${match[0]}${country}`), wording: wording.slice(match[0].length) };
}
