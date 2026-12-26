import type { Stage } from '../../core/status/index.js';
import { normalizeStatusWording, type CarrierStatusMap } from '../../core/status/statusMap.js';
import statuses from './statuses.json' with { type: 'json' };

const WORDINGS = new Map<string, Stage>(statuses.entries.filter((entry) => entry.stage).map((entry) => [normalizeStatusWording(entry.wording), entry.stage as Stage]));
// Rows whose wording carries the shipment's own details: the warehouse's city, the vessel and its
// dates, or FedEx's note of where it left the parcel.
const PATTERNS: readonly (readonly [RegExp, Stage])[] = [
  [/^[a-z ]+, [a-z ]+, arrival at outward office of exchange$/u, 'accepted'],
  [/^【cn】您的订单已开船/u, 'in_transit'],
  [/^已送达[,，]/u, 'delivered'],
];

/**
 * The stage YJI's map gives one of its rows, by its `normalizeStatusWording` wording: the
 * forwarder's own rows and notes, the platform's script and the FedEx rows the tracker copies in
 * FedEx's Chinese.
 */
export function yjiStage(_code: string | null, wording: string): Stage | undefined {
  return WORDINGS.get(wording) ?? PATTERNS.find(([pattern]) => pattern.test(wording))?.[1];
}

// The forwarder's note of the sailing and arrival it expects, with the vessel: "【CN】您的订单预计3.25开船，4.9到港，…".
const PLANNED_SAILING = /^【cn】您的订单预计.*开船/u;

/** Whether a row, by its `normalizeStatusWording` wording, only announces the sailing: the parcel stays where the scan before it put it. */
export const isYjiNotice = (_code: string | null, wording: string): boolean => PLANNED_SAILING.test(wording);

export const statusMap: CarrierStatusMap = { stage: yjiStage, gaps: [],
  gapNote: (_code, wording) => (PLANNED_SAILING.test(wording) ? 'The sailing and arrival the forwarder expects: a forecast, so it keeps the stage of the scan before it.' : undefined) };
