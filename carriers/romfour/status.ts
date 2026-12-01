/**
 * Romfour's statuses, the names its tracker gives each row and the parcel's label. Its public
 * sample showed the AWB registered and then waiting. Other wording falls to the shared rules.
 */
import { classifyWording, type ClassifiedWording, type Stage } from '../../core/status/index.js';
import { normalizeStatusWording, type CarrierStatusMap } from '../../core/status/statusMap.js';

/** Lower case, single spaces and no diacritics, so "Înregistrată" and "Inregistrata" read alike. */
const wordingKey = (wording: string): string => normalizeStatusWording(wording).normalize('NFD').replace(/\p{M}/gu, '');

const WORDINGS: ReadonlyMap<string, Stage> = new Map([
  // The AWB was issued for the parcel, before it is collected.
  ['inregistrata', 'registered'],
]);

/** "În așteptare", a wait the page gives no reason for. */
const WAITING = 'in asteptare';
const WAITING_NOTE = 'A wait the tracker gives no reason for, after the registration: it moves nothing and keeps the stage of the row before it.';

/** The stage Romfour's map gives a status, or undefined for one it does not list. */
export function romfourMappedStage(wording: string): Stage | undefined {
  return WORDINGS.get(wordingKey(wording));
}

/** A status's stage: Romfour's map, else the shared wording rules; null for the wait and wording nothing reads. */
export function romfourStage(wording: string): ClassifiedWording | null {
  const mapped = romfourMappedStage(wording);
  if (mapped) return { stage: mapped, source: 'carrier_map' };
  if (wordingKey(wording) === WAITING) return null;
  const worded = classifyWording(wording, 'in_transit');
  return worded.source === 'none' ? null : worded;
}

export const statusMap: CarrierStatusMap = {
  stage: (_code, wording) => romfourMappedStage(wording),
  gaps: [],
  gapNote: (code, wording) => code === null && wordingKey(wording) === WAITING ? WAITING_NOTE : undefined,
  wholeWording: true,
};
