import { classifyWording, type ClassifiedWording, type Stage } from '../../core/status/index.js';
import type { CarrierStatusMap } from '../../core/status/statusMap.js';

/**
 * The waybill's status codes, which the results page shows above the scans. Only codes seen on
 * the tracker are mapped.
 */
const CODES: ReadonlyMap<string, Stage> = new Map([
  ['DS', 'exception'],
]);

/** The scans' remarks, which carry no code. Only remarks seen on the tracker are mapped. */
const REMARKS: ReadonlyMap<string, Stage> = new Map([
  ['shipment information received', 'registered'],
  ['shipment received by carrier', 'accepted'],
  ['arrive to headquarters warehouse', 'in_transit'],
  ['shipment is out for delivery', 'out_for_delivery'],
  ['destroy shipments', 'exception'],
]);

const key = (wording: string) => wording.toLocaleLowerCase('en-US').replace(/\s+/g, ' ').trim();

/** The stage the map gives a status code, if it knows it. */
export function vnlinCodeStage(code: string): Stage | undefined {
  return CODES.get(code.trim().toUpperCase());
}

/** The stage the map gives a remark, if it knows it. */
export function vnlinRemarkStage(wording: string): Stage | undefined {
  return REMARKS.get(key(wording));
}

/** A remark's stage: the map, else the shared wording rules, else nothing. */
export function vnlinStage(wording: string): ClassifiedWording | null {
  const mapped = vnlinRemarkStage(wording);
  if (mapped) return { stage: mapped, source: 'carrier_map' };
  const worded = classifyWording(wording, 'in_transit');
  return worded.source === 'none' ? null : worded;
}

/** What the map says about one status: by its code when it has one, else by its wording. */
export const statusMap: CarrierStatusMap = {
  stage: (code, wording) => (code ? vnlinCodeStage(code) : vnlinRemarkStage(wording)),
  gaps: [],
};
