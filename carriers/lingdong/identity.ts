import type { SameInstantIdentityPolicy, SameInstantScan } from '../../core/catalog/eventIdentity.js';
import { translatedScanPolicy } from '../../core/status/english.js';
import { hualeiIdentityPolicy } from '../gzyl/identity.js';
import { lingdongShown, repeatsLingdongRow } from './status.js';

// Rows stored in Chinese, with their English or alone, before the adapter showed the English are taken over
// by the English row at the same instant and place, as are the shared client's other rereadings.
const translated = translatedScanPolicy('lingdong', lingdongShown);
const shared = hualeiIdentityPolicy('lingdong');
// A scan stored as its headline alone, before the tracker listed it with its sentence too, is taken
// over by the fuller row the adapter then keeps, at the same instant and place.
const fuller = (incoming: SameInstantScan, stored: SameInstantScan) => incoming.location.trim() === stored.location.trim()
  && incoming.providerCode === stored.providerCode && repeatsLingdongRow(stored.description, incoming.description);
export const sameInstantIdentityPolicy: SameInstantIdentityPolicy = {
  ...shared,
  matches: (incoming, stored) => translated.matches!(incoming, stored) || shared.matches!(incoming, stored) || fuller(incoming, stored),
};
