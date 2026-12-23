import type { Stage } from '../../core/status/index.js';
import { normalizeStatusWording, type CarrierStatusMap } from '../../core/status/statusMap.js';
import statuses from './statuses.json' with { type: 'json' };

const WORDINGS = new Map<string, Stage>(statuses.entries.map((entry) => [normalizeStatusWording(entry.wording), entry.stage as Stage]));
// The last-mile carrier's failed attempt, which goes on with the driver's note.
const FAILED_ATTEMPT = /^delivery failed\b/;

/**
 * The stage Yilong Logistics' map gives a row, by its `normalizeStatusWording` wording.
 * A row's kind code, when it has one, groups many wordings and decides nothing.
 */
export function yilongStage(_code: string | null, wording: string): Stage | undefined {
  return WORDINGS.get(wording) ?? (FAILED_ATTEMPT.test(wording) ? 'failed_attempt' : undefined);
}

// DHL's repackaging of a parcel, in German and in English.
const REPACKAGED_DE = /^Die Sendung wurde in der Nachverpackung von DHL bearbeitet\b/;
const REPACKAGED_EN = /\bthe shipment was repackaged by DHL\b/;

/** The tracker copies DHL's repackaging in both languages at one clock: the German row repeats the English one. */
export const repeatsYilongRow = (wording: string, other: string): boolean => REPACKAGED_DE.test(wording) && REPACKAGED_EN.test(other);

export const statusMap: CarrierStatusMap = { stage: yilongStage, gaps: [] };
