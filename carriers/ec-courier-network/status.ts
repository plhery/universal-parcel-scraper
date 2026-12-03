import type { Stage } from '../../core/status/index.js';
import type { CarrierStatusMap } from '../../core/status/statusMap.js';
import statuses from './statuses.json' with { type: 'json' };

/**
 * The tracking page's event codes, which come as the code and a reason, "D1/NS". The page's
 * names for the codes and the stages they give are in `statuses.json`.
 */
interface Entry { readonly code: string; readonly wording: string; readonly stage?: string; readonly note?: string }
const ENTRIES = statuses.entries as readonly Entry[];
const STAGES = new Map(ENTRIES.filter(({ stage }) => stage).map(({ code, stage }) => [code, stage as Stage]));
const NAMES = new Map(ENTRIES.map(({ code, wording }) => [code, wording]));
// The codes of a collection from the sender, after which reason CA is a failed collection attempt.
const COLLECTION = new Set(['CA', 'CB', 'CD', 'CF', 'CR', 'CS']);

/** The page's names for the reasons, by code; NS is the normal process and names nothing. */
const REASONS: ReadonlyMap<string, string> = new Map([
  ['BD', 'Bad weather conditions'], ['AJ', 'Address issue'], ['A1', 'Attempted delivery - recipient unavailable'],
  ['AN', 'No one available to receive the shipment'], ['G7', 'Held at carrier facility'],
  ['A3', 'Delivery delayed due to operational reasons'], ['G9', 'Incorrect address'], ['F5', 'Shipment rescheduled'],
  ['Z1', 'Shipment created but not yet picked up'], ['Z2', 'Shipment pending carrier assignment'],
  ['Z3', 'Shipment held due to regulatory reasons'], ['Z4', 'Delivery attempt failed'], ['Z5', 'Return initiated by the customer'],
  ['H1', 'Held at customs'], ['H4', 'Shipment pending customs clearance'], ['H5', 'Shipment detained by customs'],
  ['H6', 'Shipment rejected by customs'], ['H7', 'Shipment returned due to customs issue'],
  ['AI', 'Additional information needed for delivery'], ['I2', 'Shipment in transit to final facility'], ['I3', 'Shipment misrouted'],
  ['AF', 'Address format issue'], ['J6', 'Recipient refused the delivery'], ['J9', 'Shipment returned to sender'],
  ['Y1', 'Damaged in transit'], ['Y2', 'Lost in transit'], ['Y3', 'Shipment stolen'], ['Y4', 'Delivery delayed due to safety concerns'],
  ['Y5', 'Shipment contents restricted'], ['Y6', 'Shipment requires special handling'], ['BR', 'Shipment returned by carrier'],
  ['DQ', 'Shipment delayed due to quarantine'], ['PL', 'Pending logistics processing'], ['Q1', 'Awaiting carrier pickup'],
  ['Q2', 'Shipment rerouted'], ['Q3', 'Shipment held for further inspection'], ['Q4', 'Shipment requires additional documentation'],
  ['AY', 'Shipment awaiting recipient pickup'], ['BC', 'Shipment blocked due to security reasons'],
  ['AA', 'Shipment missing required documentation'], ['I6', 'Shipment delayed due to capacity constraints'],
  ['BG', 'Shipment flagged for additional screening'], ['AO', 'Shipment requires authorization'], ['W1', 'Warehouse processing delay'],
  ['W2', 'Warehouse system issue'], ['W3', 'Warehouse staffing delay'], ['W4', 'Warehouse inventory issue'],
  ['BB', 'Shipment blocked due to payment issue'], ['K7', 'Shipment delayed due to airline issue'],
  ['3C', 'Shipment waiting for consolidation'], ['S1', 'Delivery rescheduled by the recipient'],
  ['L2', 'Shipment delayed due to technical issues'], ['RC', 'Shipment recalled by sender'],
  ['M8', 'Shipment returned due to delivery failure'], ['3E', 'Shipment held for export compliance'],
  ['P6', 'Shipment pending pickup at carrier facility'], ['1B', 'Shipment delayed due to natural disaster'],
  ['G2', 'Shipment delayed due to unforeseen circumstances'], ['G3', 'Shipment damaged during transit'],
  ['E8', 'Shipment requires verification'], ['G1', 'Shipment lost during transit'], ['G4', 'Shipment flagged for investigation'],
  ['H8', 'Shipment rejected by recipient'], ['H9', 'Shipment detained for security screening'],
  ['FW', 'Shipment requires further handling'], ['AV', 'Shipment awaiting verification'],
  ['2L', 'Shipment delayed due to unknown reasons'], ['CB', 'Collection scheduled as requested'],
  ['CF', 'Collection could not be completed'], ['CR', 'Collection refused by sender'],
  ['CS', 'Collection rescheduled to new date/time'], ['CN', 'No one available for collection'],
  ['CT', 'Technical issue prevented collection'], ['CW', 'Weather conditions prevented collection'],
  ['CD', 'Collection successfully completed'],
]);

/** The event code without its reason: "D1" of "D1/NS". */
export const ecnCodeKey = (code: string): string => code.trim().toUpperCase().split('/')[0]!.trim();
export const ecnStage = (code: string): Stage | undefined => STAGES.get(ecnCodeKey(code));
export const ecnStatusName = (code: string): string | undefined => NAMES.get(ecnCodeKey(code));

/**
 * The page's name for a reason, or undefined for the normal process and a reason it does not name.
 * The page's script names CA twice; it is a failed collection attempt after a collection code and
 * a carrier delay after any other.
 */
export function ecnReason(reason: string, code: string): string | undefined {
  const key = reason.trim().toUpperCase();
  if (key === 'CA') return COLLECTION.has(ecnCodeKey(code)) ? 'Collection attempt made but unsuccessful' : 'Carrier delay';
  return REASONS.get(key);
}

export const statusMap: CarrierStatusMap = {
  codeKey: ecnCodeKey,
  stage: (code) => (code ? ecnStage(code) : undefined),
  gaps: ENTRIES.filter(({ stage }) => !stage).map(({ code, note }) => ({ code, note: note ?? 'No stage.' })),
};
