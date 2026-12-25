import type { SameInstantIdentityPolicy, SameInstantScan } from '../../core/catalog/eventIdentity.js';
import { MRW_NEUTRAL_STATUS } from './status.js';

const normalized = (value: string) => value.replace(/\s+/g, ' ').trim().toLocaleUpperCase('es-ES');
// A scan stored before the office's code was left out of its place still names the office's town after the code, and
// one stored before an office in Portugal named its country has the town alone. "Corporate" is no longer a place.
const place = (value: string) => normalized(value).replace(/^\d{5} /, '').replace(/, PT$/, '').replace(/^CORPORATE$/, '');

// The statuses whose rows were stored under the neutral label before the map knew them.
const ONCE_NEUTRAL: ReadonlySet<string> = new Set(['DESTINATARIO DESCONOCIDO', 'EMISOR APLAZA LA RECOGIDA']);

// MRW scans have no code. A hub scan stored before its bracketed label was
// read gains that label in place, and a scan stored with its office's code
// before the town loses the code in place; its wording still names the same scan.
// Apps store only scans with an instant, which an MRW scan has when its office
// settles its clock.
function matches(incoming: SameInstantScan, stored: SameInstantScan): boolean {
  const wording = normalized(incoming.description);
  const location = place(incoming.location);
  const savedLocation = place(stored.location);
  if (normalized(stored.description) === normalized(MRW_NEUTRAL_STATUS) && ONCE_NEUTRAL.has(wording)) return location === savedLocation;
  return Boolean(wording) && wording === normalized(stored.description)
    && (location === savedLocation || (!savedLocation && / \([\p{L} ]+\)$/u.test(location)));
}

export const sameInstantIdentityPolicy: SameInstantIdentityPolicy = {
  sourceCarrierId: 'mrw', storedSources: ['mrw'], requireProviderCode: false, matchEachScan: true, matches,
};
