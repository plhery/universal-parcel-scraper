import type { Stage } from '../../core/status/index.js';
import { normalizeStatusWording, type CarrierStatusMap } from '../../core/status/statusMap.js';
import statuses from './statuses.json' with { type: 'json' };

// The status codes of NCS's card tracker, which its page names, and the pickup statuses its general
// tracker's page names without a code.
const CODES = new Map<string, Stage>(statuses.entries.flatMap((entry) => ('code' in entry && entry.code ? [[entry.code, entry.stage as Stage]] : [])));
const WORDINGS = new Map<string, Stage>(statuses.entries.flatMap((entry) =>
  ('code' in entry && entry.code ? [] : [[normalizeStatusWording(entry.wording), entry.stage as Stage]])));

/** The stage of a card tracker status code; undefined for one the map does not know. */
export function ncsStage(code: string): Stage | undefined {
  return CODES.get(code.trim());
}

export const statusMap: CarrierStatusMap = {
  stage: (code, wording) => (code ? CODES.get(code.trim()) : undefined) ?? WORDINGS.get(wording),
  gaps: [],
};
