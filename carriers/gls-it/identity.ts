import type { SameInstantIdentityPolicy, SameInstantScan } from '../../core/catalog/eventIdentity.js';
import { translatedScanPolicy } from '../../core/status/english.js';
import { normalizeStatusWording } from '../../core/status/statusMap.js';
import { glsItalyEnglish, withoutGLSItalyNote } from './status.js';

const translated = translatedScanPolicy('gls-it', glsItalyEnglish);
const withoutNote = (scan: SameInstantScan): SameInstantScan => ({ ...scan, description: withoutGLSItalyNote(scan.description) });

// The service words a scan in English or Italian, as the lookup asks, and
// either locale sometimes answers in the other's words. At one instant, a scan
// in one language takes over the row stored in the other when its sentence
// translates the stored one. The depot's note after the sentence is left out
// of the comparison: rows were stored without it, and it has words of its own
// in each language.
export const sameInstantIdentityPolicy: SameInstantIdentityPolicy = {
  ...translated,
  matches: (incoming, stored) => {
    const [read, row] = [withoutNote(incoming), withoutNote(stored)];
    return translated.matches!(read, row) || (incoming.description !== stored.description
      && normalizeStatusWording(read.description) === normalizeStatusWording(row.description) && read.location.trim() === row.location.trim());
  },
};
