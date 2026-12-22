import { locatePlace } from '../../places/index.js';
import { trackingPlace } from '../../places/trackingLocation.js';
import { countryZones } from '../../places/zones.js';

/** The legal form after a network's name ("Ag", "Gmbh", "Sp. Z O.o."), word by word. */
const LEGAL_FORM = new Set(['ag', 'gmbh', 'b.v.', 'bv', 'n.v.', 'nv', 'sa', 's.a.', 'sp.', 'z', 'o.o.', 'zo.o.', 'ltd', 'ltd.', 'limited',
  'sro', 's.r.o.', 'a/s', 'as', 'ab', 'oy', 'kft', 'kft.', 'doo', 'd.o.o.', 'srl', 's.r.l.', 'uab', 'sia', 'spa', 's.p.a.', 'sas', 's.a.s.']);

/**
 * The clock of the DPD network abroad a scan row names as its recorder ("Dpd (schweiz) Ag"), from the country its
 * name gives, when that country keeps one; null for DPD UK's own, a Pickup shop's or a sender's. Such a network
 * records its scans on its country's wall clock, which DPD UK's history and Ship24's copy of it give without an
 * offset: DPD Switzerland's arrival at the delivery depot came at the wall clock DPD's group service gives with
 * Switzerland's offset.
 */
export function dpdNetworkZone(recorder: string): string | null {
  const name = /^dpd\s+(.{2,60})$/i.exec(recorder.trim())?.[1];
  if (!name) return null;
  const words = name.replace(/[()]/g, ' ').trim().split(/\s+/);
  while (words.length > 1 && LEGAL_FORM.has(words.at(-1)!.toLowerCase())) words.pop();
  const read = trackingPlace(words.join(' '));
  if (!read.country || read.place) return null;
  const zones = countryZones(read.country);
  return zones.length === 1 ? zones[0]! : null;
}

// The countries whose Chronopost records its scans under the depot's town. A bare town of another country is as likely
// a company's name or a namesake: "Spring" is a postal network, "Athlone" a depot in Ireland and a suburb of Cape Town.
const DEPOT_TOWNS: ReadonlySet<string> = new Set(['FR', 'PT']);

/**
 * The place a scan row names as its recorder, as DPD UK shows a partner's scans abroad: a country alone ("Saudi
 * Arabia"), or Chronopost's depot town ("Tremblay En France"), with its country. Null for a network, a Pickup shop or
 * a company, whose names say no place: "Dpd (nederland) B.v." is not in the American Nederland.
 */
export function recorderPlace(recorder: string): string | null {
  const name = recorder.trim();
  if (!name || /^dpd\b/i.test(name)) return null;
  const read = trackingPlace(name);
  if (read.country) return read.place ? null : name;
  const place = locatePlace(name);
  return place?.precision === 'city' && DEPOT_TOWNS.has(place.country) ? `${name}, ${place.country}` : null;
}
