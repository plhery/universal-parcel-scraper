import type { Stage } from '../../core/status/index.js';
import { normalizeStatusWording, type CarrierStatusMap } from '../../core/status/statusMap.js';
import statuses from './statuses.json' with { type: 'json' };

type Entry = { code?: string; wording: string; stage?: string; unmapped?: boolean; note?: string };

// The tracker's event codes, and the shipment details page's wordings, which come without one.
const codes = new Map<string, Stage>();
const wordings = new Map<string, Stage>();
const gaps: { code?: string; wording?: string; note: string }[] = [];
for (const entry of statuses.entries as Entry[]) {
  const code = entry.code?.toUpperCase();
  if (entry.stage && code) codes.set(code, entry.stage as Stage);
  else if (entry.stage) wordings.set(normalizeStatusWording(entry.wording), entry.stage as Stage);
  else if (entry.unmapped) gaps.push({ ...(code ? { code } : { wording: normalizeStatusWording(entry.wording) }), note: entry.note ?? '' });
}

/** The stage of a scan by its event code, else by its whole wording; undefined for one the map does not know. */
export function postaPlusStage(code: string | null, wording: string): Stage | undefined {
  return (code ? codes.get(code.toUpperCase()) : undefined) ?? wordings.get(normalizeStatusWording(wording));
}

export const statusMap: CarrierStatusMap = {
  codeKey: (code) => code.toUpperCase(),
  stage: postaPlusStage,
  gaps,
};
