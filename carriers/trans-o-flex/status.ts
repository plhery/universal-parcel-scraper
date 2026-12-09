import { classifyWording, type ClassifiedWording, type Stage } from '../../core/status/index.js';
import { normalizeStatusWording, type CarrierStatusMap } from '../../core/status/statusMap.js';
import statuses from './statuses.json' with { type: 'json' };

const WORDING: ReadonlyMap<string, Stage> = new Map(statuses.entries.map((entry) => [normalizeStatusWording(entry.wording), entry.stage as Stage]));

/**
 * The tracker's five steps by the shipment's progress code, in the wording of its German strings
 * (`SHIPMENT.State10` to `State50`), staged as `statuses.json` records them.
 */
const PROGRESS: ReadonlyMap<number, { wording: string; stage: Stage }> = new Map(([
  [10, 'Sendung an trans-o-flex übergeben'], [20, 'Sendung ist unterwegs zum Zustellzentrum'],
  [30, 'Sendung wird im Zustellzentrum bearbeitet'], [40, 'Sendung in Zustellung'], [50, 'Sendung zugestellt'],
] as const).map(([code, wording]) => [code, { wording, stage: WORDING.get(normalizeStatusWording(wording))! }]));

/**
 * The scans' codes the tracker reads as the delivery: it dates "Zugestellt am" by the first scan with
 * one of them. Its script words no other code (it counts KWE, RWE and BLD as first scans without
 * naming them), so the others stage nothing on their own.
 */
const DELIVERY_CODES: ReadonlySet<string> = new Set(['40', '41', '42']);

/** The step a shipment's progress code names, or nothing for a code the tracker has no step for. */
export function transOFlexProgress(code: unknown): { wording: string; stage: Stage } | undefined {
  const value = typeof code === 'string' && /^\d{2}$/.test(code) ? Number(code) : code;
  return typeof value === 'number' ? PROGRESS.get(value) : undefined;
}

/** Whether a scan's code is one the tracker dates the delivery by. */
export function isTransOFlexDelivery(code: string): boolean {
  return DELIVERY_CODES.has(code);
}

/** A scan's stage: its delivery code, a step's wording, the shared wording rules, or nothing. */
export function transOFlexStage(code: string, description: string): ClassifiedWording | null {
  const mapped = isTransOFlexDelivery(code) ? 'delivered' : WORDING.get(normalizeStatusWording(description));
  if (mapped) return { stage: mapped, source: 'carrier_map' };
  const worded = classifyWording(description, 'in_transit');
  return worded.source === 'none' ? null : worded;
}

export const statusMap: CarrierStatusMap = {
  stage: (code, wording) => (code && isTransOFlexDelivery(code) ? 'delivered' : WORDING.get(normalizeStatusWording(wording))),
  gaps: [],
};
