import type { Stage } from '../../core/status/index.js';
import { normalizeStatusWording, type CarrierStatusMap } from '../../core/status/statusMap.js';
import statuses from './statuses.json' with { type: 'json' };

/**
 * The event codes APC's tracker gives its own scans and the partners' scans it
 * relays, in its own wording. The same code means the same thing whichever
 * partner delivers the parcel; the tracker files each code under one category,
 * which the comments name.
 */
const CODES: ReadonlyMap<string, Stage> = new Map([
  ['DR', 'registered'], // Data received: the sender created the label.
  ['50', 'accepted'], // Scanned at APC.
  ['911', 'in_transit'], // Ready for export at APC.
  ['912', 'in_transit'], // Departed APC's facility.
  ['914', 'in_transit'], // Arrived at an airport.
  ['915', 'in_transit'], // Departed an airport.
  ['01', 'in_transit'],
  ['04', 'in_transit'],
  ['09', 'in_transit'],
  ['21', 'in_transit'], // With the local carrier.
  ['30', 'in_transit'], // Arrived at an airport terminal.
  ['31', 'in_transit'],
  ['52', 'in_transit'], // On its way to the destination country.
  ['57', 'in_transit'], // Arrived at a local courier.
  ['64', 'in_transit'], // Arrived at a facility.
  ['51', 'in_transit'], // Arrived at a facility on the way, the arrival beside 52's departure.
  ['317', 'in_transit'],
  ['24', 'in_transit'], // Delayed: days after APC's departure, the parcel still on its way.
  ['02', 'customs'], // Customs inspection in progress.
  ['227', 'customs'],
  ['03', 'in_transit'], // Cleared customs: the parcel moves on.
  ['08', 'out_for_delivery'],
  ['28', 'failed_attempt'], // The local carrier missed the recipient and comes back.
  ['17', 'ready_for_pickup'], // Ready for pickup at a collection point.
  ['11', 'delivered'],
  ['201', 'delivered'],
  ['214', 'delivered'],
  ['215', 'delivered'], // Delivered to a safe place, at the second of the delivering post's own scan.
]);

/** APC's own scans at its facilities, which it stamps in UTC. */
const OWN = new Set(['DR', '50', '911', '912']);

/** A code as the map keys it. */
export function apcCodeKey(code: string): string {
  return code.trim().toUpperCase();
}

/** The stage of an event code, or nothing for one the map leaves out or does not know. */
export function apcStage(code: string): Stage | undefined {
  return CODES.get(apcCodeKey(code));
}

// APC's own wordings, each with the one stage its catalog files it under whatever the code, for a scan the tracker
// or a provider gives without its code. A wording filed under two stages has none.
const WORDINGS: ReadonlyMap<string, Stage | null> = statuses.entries.reduce((stages, { wording, stage }) => {
  const key = normalizeStatusWording(wording);
  const known = stages.get(key);
  return stages.set(key, known === undefined || known === stage ? stage as Stage : null);
}, new Map<string, Stage | null>());

/**
 * The stage of one of APC's own wordings given without its code, or nothing for
 * another wording. The partner's note that can follow it in brackets says nothing here.
 */
export function apcWordingStage(wording: string): Stage | undefined {
  const key = normalizeStatusWording(wording);
  return (WORDINGS.has(key) ? WORDINGS.get(key) : WORDINGS.get(key.replace(/ \(.*\)$/, ''))) ?? undefined;
}

/** Whether a code is one of APC's own facility scans. */
export function apcOwnScan(code: string): boolean {
  return OWN.has(apcCodeKey(code));
}

export const statusMap: CarrierStatusMap = {
  codeKey: apcCodeKey,
  stage: (code, wording) => (code ? apcStage(code) : apcWordingStage(wording)),
  wholeWording: true,
  gaps: [
    { code: '340', note: 'Names the delivery partner\'s number for the parcel; it moves nothing.' },
  ],
};
