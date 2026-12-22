import type { Stage } from '../../core/status/index.js';
import { normalizeStatusWording, type CarrierStatusMap } from '../../core/status/statusMap.js';
import statuses from './statuses.json' with { type: 'json' };

const STAGES = new Map(statuses.entries.map(entry => [entry.code, entry.stage as Stage]));

/** The wording of a signature that is the recipient's. */
export const HANDOVER_WORDING = statuses.entries.find(entry => entry.code === 'YES')!.wording;
const HANDOVER = normalizeStatusWording(HANDOVER_WORDING);

// A linehaul scan: its code is the depot it goes to, so the wording says what it is.
const LINEHAUL = /^your parcel is currently in transit between our '[^']{1,60}' and '[^']{1,60}' depots\.?$/i;

/** The stage Fastway's table gives a scan: by its code, or by the wording of a linehaul between two depots. */
export function fastwayScanStage(code: string, wording: string | null | undefined): Stage | undefined {
  return STAGES.get(code) ?? (LINEHAUL.test(wording ?? '') ? 'in_transit' : undefined);
}

/**
 * The map reads a scan's code. A signature is a delivery only with the explicit delivered wording.
 * The parser also reads a pickup after the parcel has reached the network as in transit.
 */
export const statusMap: CarrierStatusMap = {
  stage: (code, wording) => (!code || (code === 'YES' && wording !== HANDOVER) ? undefined : fastwayScanStage(code, wording)),
  gaps: [],
  gapNote: (code, wording) => (code === 'YES' && wording !== HANDOVER
    ? 'A regional signature alone can be the on-forwarder\'s receipt, not the recipient\'s.' : undefined),
};
