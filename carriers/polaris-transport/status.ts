import type { ClassifiedWording, Stage } from '../../core/status/index.js';
import { normalizeStatusWording, type CarrierStatusMap } from '../../core/status/statusMap.js';

/**
 * Polaris's TruckMate status codes, as its trace page's script reads them in
 * `Current_Status`. A `/DR` suffix says the customs documents were received;
 * the page shows the same words without it.
 */
const CODES: ReadonlyMap<string, Stage> = new Map<string, Stage>([
  ['ENTERED', 'registered'],
  ['ENTERED/DR', 'registered'],
  ['SCHED FOR PICK', 'registered'],
  ['SCHED PICK/DR', 'registered'],
  ['PICKED UP', 'accepted'],
  ['PICKED UP/DR', 'accepted'],
  ['ARRV ORIG', 'in_transit'],
  ['IN TRANSIT', 'in_transit'],
  ['IN TRANSIT/DR', 'in_transit'],
  ['IN TRNS/ON FILE', 'in_transit'],
  ['CUSTOMS CLEARED', 'customs'],
  ['ARRV DEST', 'in_transit'],
  ['SCHED FOR DELV', 'in_transit'],
  ['OUT FOR DEL', 'out_for_delivery'],
  ['DELIVERED', 'delivered'],
  ['DELVD/BILLED', 'delivered'],
]);

/** The words the page shows for a code, where they differ from it. */
const WORDINGS: ReadonlyMap<string, string> = new Map([
  ['ENTERED/DR', 'ENTERED'],
  ['SCHED FOR PICK', 'SCHEDULED FOR PICKUP'],
  ['SCHED PICK/DR', 'SCHEDULED FOR PICKUP'],
  ['PICKED UP/DR', 'PICKED UP'],
  ['ARRV ORIG', 'ARRIVED AT ORIGIN'],
  ['IN TRANSIT/DR', 'IN TRANSIT'],
  ['IN TRNS/ON FILE', 'IN TRANSIT'],
  ['ARRV DEST', 'ARRIVED AT DESTINATION'],
  ['SCHED FOR DELV', 'SCHEDULED FOR DELIVERY'],
  ['OUT FOR DEL', 'OUT FOR DELIVERY'],
  ['DELVD/BILLED', 'DELIVERED & BILLED'],
]);

// The page's script reads a code with its underscores as spaces ("CUSTOMS_CLEARED").
const codeKey = (code: string): string => code.trim().replace(/_/g, ' ').replace(/\s+/g, ' ').toUpperCase();

/** The words the page shows for a status code. */
export function polarisWording(code: string): string {
  const key = codeKey(code);
  return WORDINGS.get(key) ?? key;
}

/**
 * A status code's stage. BILLED follows the delivery: the page shows a billed
 * PRO as delivered, but for an L PRO it calls the delivery date an estimate,
 * so a billed L PRO keeps no stage.
 */
export function polarisStage(code: string, number: string): ClassifiedWording | null {
  const key = codeKey(code);
  const stage = CODES.get(key) ?? (key === 'BILLED' && !number.startsWith('L') ? 'delivered' : undefined);
  return stage ? { stage, source: 'carrier_map' } : null;
}

const BY_WORDING: ReadonlyMap<string, Stage> = new Map(
  [...CODES].map(([code, stage]) => [normalizeStatusWording(polarisWording(code)), stage] as const),
);

export const statusMap: CarrierStatusMap = {
  codeKey,
  stage: (code, wording) => (code ? CODES.get(codeKey(code)) : BY_WORDING.get(normalizeStatusWording(wording))),
  wholeWording: true,
  gaps: [
    { code: 'BILLED', note: 'The page shows a billed PRO as delivered, except an L PRO, whose delivery date it calls an estimate.' },
    { code: 'CANCELLED', note: 'A cancelled order says nothing of where the freight is.' },
  ],
};
