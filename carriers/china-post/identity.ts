import type { SameInstantIdentityPolicy, SameInstantScan } from '../../core/catalog/eventIdentity.js';
import { translatedScanPolicy } from '../../core/status/english.js';
import { normalizeStatusWording } from '../../core/status/statusMap.js';
import { chinaPostEnglish, chinaPostPlace } from './status.js';

// Rows stored in China Post's Chinese label before the adapter showed its English
// are taken over by the English row at the same instant and place.
const translated = translatedScanPolicy('china-post', chinaPostEnglish);

/**
 * A row stored with its country in China Post's Chinese name (日本), which now
 * shows in English, in the same or translated wording and with codes that agree.
 */
function countryInEnglish(incoming: SameInstantScan, stored: SameInstantScan): boolean {
  const place = chinaPostPlace(stored.location);
  if (place === stored.location.trim() || place !== incoming.location.trim()) return false;
  const moved = { ...stored, location: incoming.location };
  const wording = normalizeStatusWording(incoming.description);
  return translated.matches!(incoming, moved) || (wording !== '' && wording === normalizeStatusWording(stored.description)
    && (!incoming.providerCode || !stored.providerCode || incoming.providerCode === stored.providerCode));
}

const TOLD: ReadonlySet<string> = new Set(['出口清关完成', '目的国清关完成', '待收件人向海关提交申报材料'].map(label => normalizeStatusWording(chinaPostEnglish(label)!)));
const CLEARING = normalizeStatusWording(chinaPostEnglish('清关中')!);

/**
 * A row stored as in clearance, by its state label, whose scan says more: that the clearance is over, in the web preview,
 * or that customs wait for the recipient's declaration.
 */
function clearanceTold(incoming: SameInstantScan, stored: SameInstantScan): boolean {
  return incoming.providerCode !== '' && incoming.providerCode === stored.providerCode && incoming.location.trim() === stored.location.trim()
    && TOLD.has(normalizeStatusWording(incoming.description)) && normalizeStatusWording(stored.description) === CLEARING;
}

// The destination's customs asking for its taxes (562) was once read on China's clock.
export const sameInstantIdentityPolicy: SameInstantIdentityPolicy = {
  ...translated, relabelledFrom: 'Asia/Shanghai',
  matches: (incoming, stored) => translated.matches!(incoming, stored) || countryInEnglish(incoming, stored) || clearanceTold(incoming, stored),
};
