import { classifyWording, type ClassifiedWording, type Stage } from '../../core/status/index.js';
import { normalizeStatusWording, type CarrierStatusMap } from '../../core/status/statusMap.js';
import statuses from './statuses.json' with { type: 'json' };

/**
 * The event numbers DPEX's tracker tags each scan with. Only numbers seen
 * in replies are mapped; another number falls to the wording rules.
 */
const CODES: ReadonlyMap<string, Stage> = new Map([
  ['1', 'delivered'],
  ['2', 'accepted'], // Collection: picked up from the sender.
  ['3', 'in_transit'], // In Transit to Destination.
  ['4', 'in_transit'], // Arrived Hub.
  ['10', 'customs'], // Customs processing.
  ['15', 'out_for_delivery'],
  ['23', 'in_transit'], // Sorted to Destination: sorted for the destination it travels on to.
  ['37', 'in_transit'], // Released from Customs.
  ['40', 'in_transit'], // Arrived Depot, at the delivering station.
  ['82', 'failed_attempt'], // Attempted Delivery - Rescheduled Delivery: the parcel went out again days later.
  ['90', 'registered'], // Documentation Prepared, before the collection.
  ['91', 'registered'], // Shipment Finalised, before the collection.
  ['97', 'failed_attempt'], // Attempted Delivery - Consignee Not Available.
]);

/** The stage DPEX's event numbers give a scan. */
export function dpexMappedStage(code: string): Stage | undefined {
  return CODES.get(code.trim());
}

// The wording each mapped event number is written with on DPEX's tracker.
const WORDINGS: ReadonlyMap<string, Stage> = new Map((statuses.entries as readonly { code?: string; wording: string }[])
  .flatMap((entry) => {
    const stage = entry.code ? dpexMappedStage(entry.code) : undefined;
    return stage ? [[normalizeStatusWording(entry.wording), stage] as const] : [];
  }));

/**
 * A label an aggregator relays from DPEX's tracker without its event number ("Shipment Finalised",
 * "Collection"), staged as the number it is written with. ParcelsApp files such rows under DPEX on a
 * parcel no rule names, since DPEX's twelve-digit waybills share Japanese carriers' layout.
 */
export function dpexScan(label: string): { stage: Stage; wording: string } | undefined {
  const stage = WORDINGS.get(normalizeStatusWording(label));
  return stage && { stage, wording: label.trim() };
}

const GAPS: CarrierStatusMap['gaps'] = [];
const UNSTAGED = new Set(GAPS.map((gap) => gap.code));

/** A scan's stage: its event number, else the shared wording rules, else nothing. */
export function dpexStage(code: string, wording: string): ClassifiedWording | null {
  const mapped = dpexMappedStage(code);
  if (mapped) return { stage: mapped, source: 'carrier_map' };
  if (UNSTAGED.has(code.trim())) return null;
  const worded = classifyWording(wording, 'in_transit');
  return worded.source === 'none' ? null : worded;
}

export const statusMap: CarrierStatusMap = {
  stage: (code) => (code ? dpexMappedStage(code) : undefined),
  gaps: GAPS,
};
