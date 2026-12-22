import { classifyWording, type ClassifiedWording, type Stage } from '../../core/status/index.js';
import { normalizeStatusWording, type CarrierStatusMap } from '../../core/status/statusMap.js';

/**
 * The titles of Bovo's movements, which carry no code. Bovo writes the same
 * titles whichever partner carries the parcel. Another title falls to the
 * shared wording rules.
 */
const WORDINGS: ReadonlyMap<string, Stage> = new Map(([
  ['Gönderici firmadan teslim alındı.', 'accepted'],
  ['Gönderiniz transfer merkezine ulaştı.', 'in_transit'],
  ['Gönderiniz transfer merkezinde sevk edilmeye hazırlandı.', 'in_transit'],
  ['Gönderiniz teslimat şubesine ulaşmak üzere hat aracına yüklendi.', 'in_transit'],
  // At the branch that delivers it, before it goes out.
  ['Gönderiniz teslimat şubesine ulaştı.', 'in_transit'],
  ['Gönderiniz kurye tarafından dağıtıma çıkarıldı.', 'out_for_delivery'],
  ['Gönderiniz teslim edilemedi.', 'failed_attempt'],
  // A return began, and the partner took the parcel back: it is on its way to the sender, not there yet.
  ['Gönderinizin iade süreci başladı', 'exception'],
  ['Gönderiniz iade olarak teslim alındı.', 'exception'],
  ['Gönderiniz gönderici firmaya iade olarak teslim edildi', 'returned'],
] as const).map(([wording, stage]) => [normalizeStatusWording(wording), stage]));

// The delivery, followed by a colon and the masked name of whoever took the parcel, in quotes.
const DELIVERED = normalizeStatusWording('Gönderiniz şu kişiye teslim edildi');

/** The stage Bovo's map gives a title in `normalizeStatusWording` form. */
export function bovoMappedStage(wording: string): Stage | undefined {
  if (wording === DELIVERED || wording.startsWith(`${DELIVERED}:`)) return 'delivered';
  return WORDINGS.get(wording);
}

/** A movement's stage: the map, else the shared wording rules, else nothing. */
export function bovoStage(wording: string): ClassifiedWording | null {
  const mapped = bovoMappedStage(normalizeStatusWording(wording));
  if (mapped) return { stage: mapped, source: 'carrier_map' };
  const worded = classifyWording(wording, 'in_transit');
  return worded.source === 'none' ? null : worded;
}

/** Every title seen is mapped. */
export const statusMap: CarrierStatusMap = {
  stage: (_code, wording) => bovoMappedStage(wording),
  gaps: [],
};
