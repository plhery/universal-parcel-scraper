import type { SameInstantIdentityPolicy } from '../../core/catalog/eventIdentity.js';
import { matchesDroppedLocation, matchesRereadLocation } from '../../core/catalog/locationIdentity.js';
import { translatedScanPolicy } from '../../core/status/english.js';
import { matchesRereadText } from '../gzyl/identity.js';
import { isJrtDhlCountryCode, jrtCanadaPostPlace, jrtEnglish } from './status.js';

// Rows stored in JRT's Chinese, or in both languages, before the adapter showed
// their English, and the airport row stored with the flight it books, are taken over by the
// English row at the same instant and place; a row stored with a space GBK
// lost, by the same row with the space. A DHL row stored beside a country's
// code is taken over by the same row without it, and the line's row at "CA TORONTO"
// by Canada Post's copy of it at "TORONTO, CA".
const translated = translatedScanPolicy('jrt', (wording) => jrtEnglish(null, wording));
export const sameInstantIdentityPolicy: SameInstantIdentityPolicy = {
  ...translated,
  matches: (incoming, stored) => translated.matches!(incoming, stored) || matchesRereadText(incoming, stored)
    || matchesDroppedLocation(incoming, stored, (location) => isJrtDhlCountryCode(stored.description, location))
    || matchesRereadLocation(incoming, stored, jrtCanadaPostPlace),
};
