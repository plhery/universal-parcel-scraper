import { eventPoint, type EventPoint } from '../../core/result/index.js';
import { countryName } from '../../places/trackingLocation.js';

/**
 * Where DPD Portugal scans parcels: the depots the tracker's own map links point at, with the town each stands in.
 * Two points in one town are two buildings, or one building DPD placed twice.
 */
const DEPOTS: readonly (readonly [latitude: number, longitude: number, town: string])[] = [
  [41.23695, -8.49488, 'Alfena'],
  [41.24147, -8.52565, 'Alfena'],
  [41.255667, -8.650382, 'Maia'],
  [41.231583, -8.667789, 'Maia'],
  [40.628165, -7.883411, 'Viseu'],
  [40.550461, -7.240239, 'Guarda'],
  [40.20252, -8.508446, 'Taveiro'],
  [39.47807, -8.54044, 'Torres Novas'],
  [39.477919, -8.647775, 'Alcanena'],
  [38.817974, -9.178996, 'Loures'],
  [38.753825, -9.305023, 'Cacém'],
  [38.60262, -9.05857, 'Seixal'],
];

/** DPD's labels number countries by ISO 3166-1; the tracker writes a foreign depot's country that way or by its two letters. */
const COUNTRIES: Readonly<Record<string, string>> = {
  '040': 'AT', '056': 'BE', '100': 'BG', '191': 'HR', '203': 'CZ', '208': 'DK', '233': 'EE', '246': 'FI', '250': 'FR', '276': 'DE',
  '300': 'GR', '348': 'HU', '372': 'IE', '380': 'IT', '428': 'LV', '440': 'LT', '442': 'LU', '528': 'NL', '578': 'NO', '616': 'PL',
  '620': 'PT', '642': 'RO', '703': 'SK', '705': 'SI', '724': 'ES', '752': 'SE', '756': 'CH', '792': 'TR', '826': 'GB',
};
const LETTERS: ReadonlySet<string> = new Set(Object.values(COUNTRIES));

/** The country a depot's comment names, in English, or ''. */
export function dpdPtCountry(comment: string): string {
  const code = COUNTRIES[comment] ?? (LETTERS.has(comment) ? comment : '');
  return code ? countryName(code, 'en') : '';
}

/** The town and point of the depot a map link shows, when it is one of DPD Portugal's; a link to any other place gives nothing. */
export function dpdPtDepot(link: string): { location: string; point: EventPoint } | null {
  const shown = /[?&]q(?:uery)?=(-?\d{1,2}\.\d+)(?:%2C|,)(-?\d{1,3}\.\d+)(?:&|$)/i.exec(link);
  const point = shown && eventPoint(shown[1], shown[2]);
  if (!point) return null;
  // A few hundred metres: the same building, placed again.
  const depot = DEPOTS.find(([latitude, longitude]) => Math.abs(point.latitude - latitude) < 0.003 && Math.abs(point.longitude - longitude) < 0.004);
  return depot ? { location: depot[2], point } : null;
}
