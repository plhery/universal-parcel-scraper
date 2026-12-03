import type { Stage } from '../../core/status/index.js';
import type { CarrierStatusMap } from '../../core/status/statusMap.js';
import statuses from './statuses.json' with { type: 'json' };

/** Spediamo's shipment and scan statuses, as its statuses.json records them from the tracking page's script. */
interface Entry { readonly code: string; readonly wording: string; readonly stage: string | null }

const CODES = new Map<string, Stage>();
const LABELS = new Map<string, string>();
for (const { code, wording, stage } of statuses.entries as readonly Entry[]) {
  LABELS.set(code, wording);
  if (stage) CODES.set(code, stage as Stage);
}

/** The stage of a status code. */
export const spediamoStage = (code: string): Stage | undefined => CODES.get(code);

/** The label the page shows for a status code. */
export const spediamoLabel = (code: string): string | undefined => LABELS.get(code);

export const statusMap: CarrierStatusMap = {
  stage: (code) => (code ? CODES.get(code) : undefined),
  gaps: [],
};
