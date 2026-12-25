import type { Stage } from '../../core/status/index.js';
import { normalizeStatusWording, type CarrierStatusMap } from '../../core/status/statusMap.js';
import statuses from './statuses.json' with { type: 'json' };

const STAGES = new Map(statuses.entries.flatMap(entry => ('code' in entry ? [[entry.code, entry.stage as Stage] as const] : [])));

/** The wording of a signature that is the recipient's. */
export const HANDOVER_WORDING = statuses.entries.find(entry => entry.code === 'YES')!.wording;
const HANDOVER = normalizeStatusWording(HANDOVER_WORDING);

// A linehaul scan: its code is the depot it goes to, so the wording says what it is.
const LINEHAUL = /^your parcel is currently in transit between our '[^']{1,60}' and '[^']{1,60}' depots\.?$/i;
// A depot taking the parcel in: its code is that depot too ("O01" for Pretoria, "O41" for Klerksdorp).
const RECEIVED = /^your parcel has been received in the [^.]{1,60} depot\.?$/i;

/** The stage Fastway's table gives a scan: by its code, or by the wording of a linehaul between two depots or of a depot's receipt. */
export function fastwayScanStage(code: string, wording: string | null | undefined): Stage | undefined {
  return STAGES.get(code) ?? (LINEHAUL.test(wording ?? '') || RECEIVED.test(wording ?? '') ? 'in_transit' : undefined);
}

/**
 * The map reads a scan's code, or its wording where the code is a depot. A signature is a delivery only with the explicit delivered wording.
 * The parser also reads a pickup after the parcel has reached the network as in transit.
 */
export const statusMap: CarrierStatusMap = {
  stage: (code, wording) => (code === 'YES' && wording !== HANDOVER ? undefined : fastwayScanStage(code ?? '', wording)),
  gaps: [],
  gapNote: (code, wording) => (code === 'YES' && wording !== HANDOVER
    ? 'A regional signature alone can be the on-forwarder\'s receipt, not the recipient\'s.' : undefined),
};
