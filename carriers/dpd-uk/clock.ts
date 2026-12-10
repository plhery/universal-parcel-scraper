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
