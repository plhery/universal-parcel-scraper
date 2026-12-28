import type { Stage } from '../../core/status/index.js';
import { normalizeStatusWording, type CarrierStatusMap } from '../../core/status/statusMap.js';
import statuses from './statuses.json' with { type: 'json' };

// Typed, since entries can be unmapped.
export const ENTRIES: readonly { readonly wording: string; readonly stage?: string; readonly unmapped?: boolean; readonly note: string }[] = statuses.entries;
// J&T Express Germany's rows, copied in German without their full stops, name its sites and the district in 【】, and its
// round ends with a number to call: each takes its entry whatever they name.
const wordingKey = (wording: string): string => wording.replace(/【[^【】]*】/g, '【…】')
  .replace(/^(die sendung von .* ist unterwegs zur zustellung).*$/, '$1');
const WORDINGS = new Map<string, Stage>(ENTRIES.filter((entry) => entry.stage)
  .map((entry) => [wordingKey(normalizeStatusWording(entry.wording)), entry.stage as Stage]));
// Its missed round at a delivering depot, with the reason: "[C BAW000] [Business closed]".
const MISSED_ROUND = /^(?:【[^【】]*】)?\[c[. ][a-z]{3}\d{3}\] \[[^\]]+\]$/;
// Its parcel back at that depot, before its first round or from one: "Ihre Sendung ist zu [C BAW000] zurückgekehrt".
const DEPOT_RETURN = /^ihre sendung ist zu \[c[. ][a-z]{3}\d{3}\] zurückgekehrt\.?$/;

/**
 * The stage Wiio's map gives a row, by its `normalizeStatusWording` wording.
 * A row's kind code, when it has one, groups many wordings and decides nothing.
 */
export function wiioStage(_code: string | null, wording: string): Stage | undefined {
  const key = wordingKey(wording);
  // The place that opens a row is no part of its wording, which the parser gives without it.
  return WORDINGS.get(key) ?? WORDINGS.get(key.replace(/^【…】/, '')) ?? (MISSED_ROUND.test(wording) ? 'failed_attempt' : DEPOT_RETURN.test(wording) ? 'in_transit' : undefined);
}

export const statusMap: CarrierStatusMap = {
  // The adapter reads a parcel back at its depot by the scan before it, which a row does not keep.
  stage: (code, wording) => (DEPOT_RETURN.test(wording) ? undefined : wiioStage(code, wording)),
  gapNote: (_code, wording) => (DEPOT_RETURN.test(wording)
    ? "J&T Express Germany's parcel back at the depot that delivers it: the missed round after a round, a notice after a missed round or a problem, and in transit otherwise." : undefined),
  gaps: ENTRIES.filter((entry) => entry.unmapped).map((entry) => ({ wording: normalizeStatusWording(entry.wording), note: entry.note })),
};
