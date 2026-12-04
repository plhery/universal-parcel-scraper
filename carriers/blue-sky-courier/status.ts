import type { Stage } from '../../core/status/index.js';
import type { CarrierStatusMap } from '../../core/status/statusMap.js';
import statuses from './statuses.json' with { type: 'json' };

// Each row wording the tracker writes, by the words before the city it names.
const CODED: ReadonlyMap<string, Stage> = new Map(statuses.entries.map((entry) => [entry.code, entry.stage as Stage]));
const WORDING = /^(SHIPMENT BOOKED IN|SHIPMENT RECEIVED IN|FORWARDED TO)\s+(\S.{0,80})$/i;

/** A row's code, stage and the city it names, for the wordings the tracker is seen to write. */
export function blueSkyRow(wording: string): { code: string; stage: Stage; location?: string } | undefined {
  const match = WORDING.exec(wording.trim());
  const code = match?.[1]!.toUpperCase();
  const stage = code ? CODED.get(code) : undefined;
  if (!match || !code || !stage) return undefined;
  // A forwarding names where the docket goes next, not where it is.
  return { code, stage, ...(code === 'FORWARDED TO' ? {} : { location: match[2]!.trim() }) };
}

export const statusMap: CarrierStatusMap = {
  stage: (code) => (code ? CODED.get(code) : undefined),
  gaps: [],
};
