import type { Stage } from '../../core/status/index.js';
import type { CarrierStatusMap } from '../../core/status/statusMap.js';
import statuses from './statuses.json' with { type: 'json' };

/** A status key of the tracker, with the tracking page's English for it and its stage. */
interface ElitPostStatus {
  readonly wording: string;
  readonly stage: Stage;
  /** Its place in the page's list, from the order to the delivery. */
  readonly rank: number;
}

const STATUSES: ReadonlyMap<string, ElitPostStatus> = new Map(statuses.entries
  .map((entry, rank) => [entry.code, { wording: entry.wording, stage: entry.stage as Stage, rank }]));

/** The tracker's status key, as the page names and stages it, or undefined for a key the page does not know. */
export const elitPostStatus = (key: string): ElitPostStatus | undefined => STATUSES.get(key);

export const statusMap: CarrierStatusMap = {
  stage: (code) => (code ? STATUSES.get(code)?.stage : undefined),
  gaps: [],
};
