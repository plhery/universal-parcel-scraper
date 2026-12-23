import { classifyWording, type ClassifiedWording, type Stage } from '../../core/status/index.js';
import type { CarrierStatusMap } from '../../core/status/statusMap.js';
import statuses from './statuses.json' with { type: 'json' };

/**
 * The English status the tracking page puts before a newer scan's Indonesian sentence. The page
 * repeats `Accepted at Post Office` at each branch that receives the item, so it reads as in transit.
 */
const LABELS = new Map(statuses.entries.flatMap(entry => 'code' in entry && entry.code ? [[entry.code, entry.stage as Stage] as const] : []));

/**
 * Older scans are the service's sentence alone, which names the step it records: the waybill made at
 * the counter, a process at an office, the postman's run sheet or the delivery. So does a newer scan of a round that
 * ended without one, "On Delivery: 1st Attempt | Paket akan diantar ulang karena (…)": the item will be delivered again.
 */
const STEPS: ReadonlyArray<readonly [RegExp, Stage]> = [
  [/^connote telah dibuat\b/i, 'accepted'],
  [/\bproses deliveryrunsheet\b/i, 'out_for_delivery'],
  [/\bselesai dikirim\b/i, 'delivered'],
  [/\bakan diantar ulang\b/i, 'failed_attempt'],
  [/\bproses (?:receiving|bagging|unbagging|manifestr7|loading)\b/i, 'in_transit'],
];

/** The stage of a newer scan's English status, or of an older scan's sentence. */
export function posIndonesiaMappedStage(label: string | null, wording: string): Stage | undefined {
  if (label) return LABELS.get(label);
  return STEPS.find(([pattern]) => pattern.test(wording))?.[1];
}

/** A scan's stage from the page's status or step, else the shared wording rules, else nothing. */
export function posIndonesiaStage(label: string | null, wording: string): ClassifiedWording | null {
  const mapped = posIndonesiaMappedStage(label, wording);
  if (mapped) return { stage: mapped, source: 'carrier_map' };
  for (const text of [label, wording]) {
    if (!text) continue;
    const worded = classifyWording(text, 'in_transit');
    if (worded.source !== 'none') return worded;
  }
  return null;
}

/** Newer scans carry the page's English status as their code; older ones are read by the step their sentence names. */
export const statusMap: CarrierStatusMap = {
  stage: (code, wording) => posIndonesiaMappedStage(code, wording),
  gaps: [],
};
