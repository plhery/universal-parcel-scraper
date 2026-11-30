import { classifyWording, type ClassifiedWording, type Stage } from '../../core/status/index.js';
import type { CarrierStatusMap } from '../../core/status/statusMap.js';

/**
 * The event numbers RR Express's tracker tags each scan with: the GETOnline
 * network's numbers under RR's wordings. Only numbers seen in replies are
 * mapped; another number falls to the wording rules.
 */
const CODES: ReadonlyMap<string, Stage> = new Map([
  ['3', 'in_transit'], // In Transit to Hub.
  ['4', 'in_transit'], // Arrived Hub.
  ['15', 'out_for_delivery'],
  ['18', 'failed_attempt'], // Delivery Attempted - No One Available/Home.
]);

/** The stage RR Express's event numbers give a scan. */
export function rrExpressMappedStage(code: string): Stage | undefined {
  return CODES.get(code.trim());
}

const GAPS: CarrierStatusMap['gaps'] = [
  { code: '45', note: 'Shipment Returned to Sending Station, seen after a failed attempt as RR’s last scan of a parcel another GETOnline courier then delivered: it went back to that courier. The wording also fits a return to the sender, so it moves nothing.' },
];
const UNSTAGED = new Set(GAPS.map((gap) => gap.code));

/** A scan's stage: its event number, else the shared wording rules, else nothing. */
export function rrExpressStage(code: string, wording: string): ClassifiedWording | null {
  const mapped = rrExpressMappedStage(code);
  if (mapped) return { stage: mapped, source: 'carrier_map' };
  if (UNSTAGED.has(code.trim())) return null;
  const worded = classifyWording(wording, 'in_transit');
  return worded.source === 'none' ? null : worded;
}

export const statusMap: CarrierStatusMap = {
  stage: (code) => (code ? rrExpressMappedStage(code) : undefined),
  gaps: GAPS,
};
