import { classifyWording, type ClassifiedWording, type Stage } from '../../core/status/index.js';
import type { CarrierStatusMap } from '../../core/status/statusMap.js';

/**
 * The UPU's EMSEVT event codes, with the English names Somali Post's tracking page gives them and the
 * stage each one means. The page explains EDH as the item ready to be collected, EDF as the item waiting
 * at the local delivery depot, EDX as an import stopped, the item perhaps going back, and EXX as an export
 * cancelled. EMX is an older code for an item leaving a sorting centre.
 */
const CODES: ReadonlyMap<string, readonly [Stage, string]> = new Map([
  ['EMA', ['accepted', 'Posting/collection']],
  ['EMB', ['in_transit', 'Arrival at outward office of exchange']],
  ['EMC', ['in_transit', 'Departure from outward office of exchange']],
  ['EXA', ['customs', 'Item presented to export customs/security']],
  ['EXB', ['customs', 'Item held by export customs/security']],
  ['EXC', ['in_transit', 'Item returned from export customs/security']],
  ['EXD', ['in_transit', 'Item held at outward office of exchange']],
  ['EXX', ['exception', 'Export cancellation']],
  ['EMJ', ['in_transit', 'Arrival at transit office of exchange']],
  ['EMK', ['in_transit', 'Departure from transit office of exchange']],
  ['EMD', ['in_transit', 'Arrival at inward office of exchange']],
  ['EDA', ['in_transit', 'Held at inward office of exchange']],
  ['EDB', ['customs', 'Item presented to import customs']],
  ['EME', ['customs', 'Held by import customs']],
  ['EDC', ['in_transit', 'Item returned from customs (import)']],
  ['EMF', ['in_transit', 'Departure from inward office of exchange']],
  ['EDD', ['in_transit', 'Item into sorting centre']],
  ['EDE', ['in_transit', 'Item out of sorting centre']],
  ['EMG', ['in_transit', 'Arrival at delivery office']],
  ['EDF', ['ready_for_pickup', 'Item held at delivery depot']],
  ['EDG', ['out_for_delivery', 'Item out for physical delivery']],
  ['EDH', ['ready_for_pickup', 'Item arrival at collection point']],
  ['EMH', ['failed_attempt', 'Unsuccessful delivery attempt']],
  ['EMI', ['delivered', 'Final delivery']],
  ['EDX', ['exception', 'Import terminated']],
  ['EMX', ['in_transit', 'Item out of sorting centre']],
]);

// The item's overall state when no scan has a stage: the page's Accepted, In Transit and Delivered.
const STATES: ReadonlyMap<number, Stage> = new Map([[1, 'accepted'], [2, 'in_transit'], [3, 'delivered']]);

/** The stage the map gives a UPU event code. */
export function somaliPostMappedStage(code: string | null | undefined): Stage | undefined {
  return code ? CODES.get(code.trim().toUpperCase())?.[0] : undefined;
}

/** The English name the tracking page gives a UPU event code. */
export function somaliPostWording(code: string): string | undefined {
  return CODES.get(code)?.[1];
}

/** The stage of the item's `stateCode`, a number or its digits. */
export function somaliPostStateStage(value: unknown): Stage | undefined {
  const state = typeof value === 'string' && /^\d$/.test(value.trim()) ? Number(value) : value;
  return typeof state === 'number' ? STATES.get(state) : undefined;
}

/** A scan's stage: its event code, else the shared wording rules, else nothing, which keeps it visible for review. */
export function somaliPostStage(code: string | null, wording: string): ClassifiedWording | null {
  const mapped = somaliPostMappedStage(code);
  if (mapped) return { stage: mapped, source: 'carrier_map' };
  const worded = classifyWording(wording, 'in_transit');
  return worded.source === 'none' ? null : worded;
}

/** The event code sets the stage; the map leaves nothing out on purpose. */
export const statusMap: CarrierStatusMap = {
  stage: (code) => somaliPostMappedStage(code),
  gaps: [],
};
