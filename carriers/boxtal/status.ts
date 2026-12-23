import { classifyWording, type ClassifiedWording, type Stage } from '../../core/status/index.js';
import { type CarrierStatusMap } from '../../core/status/statusMap.js';
import { comparableText } from '../mondial-relay/status.js';

/**
 * Boxtal files each scan of the collecting carrier under a state letter of its
 * own, beside the carrier's text. The tracking page shows the letter's label
 * (`boxtalState.*` in its translations): A waiting for pick-up, B waiting for
 * drop-off, C in transit, D exception, E delivery attempt, F and H delivered,
 * G at a relay point, R returned and Z other.
 */
const STATES: ReadonlyMap<string, Stage> = new Map([
  ['A', 'registered'],
  ['B', 'registered'],
  ['C', 'in_transit'],
  ['D', 'exception'],
  ['E', 'failed_attempt'],
  ['F', 'delivered'],
  ['G', 'ready_for_pickup'],
  ['H', 'delivered'],
  ['R', 'returned'],
]);

/** The stage Boxtal's state letter gives a scan. */
export function boxtalMappedStage(state: string | null): Stage | undefined {
  return state === null ? undefined : STATES.get(state);
}

/**
 * Mondial Relay's substitute relay: the relay asked for cannot take the parcel, and the carrier chooses another,
 * then forces it ("Replace Relais / Forçage du relais de substitution"). The parcel goes on to that relay.
 */
const SUBSTITUTE_RELAY = 'relais de substitution';

/** Chronopost's scan that starts the way back ("Colis en retour expéditeur"), which Boxtal files under R, returned. */
const ON_ITS_WAY_BACK = 'en retour expediteur';

/**
 * A scan's stage: its state letter's, else the shared wording rules', else nothing. Letter C, in transit, also
 * covers the delivery round, which the carrier's text names ("Mise en tournée"): that text gives it. Boxtal files
 * the choice of a substitute relay under C and its forcing under D, exception; both read as in transit, as Mondial
 * Relay's own tracking reads them. A return that has only started, filed under R, is an exception. Letter E holds
 * more than attempts: with the sub-status OTHER beside it, the carrier's text alone decides ("Instruction de
 * livraison reçue", at the clock of the attempt it follows).
 */
export function boxtalStage(state: string | null, description: string, subStatus?: unknown): ClassifiedWording | null {
  if (state === 'D' && comparableText(description).includes(SUBSTITUTE_RELAY)) return { stage: 'in_transit', source: 'carrier_map' };
  if (state === 'R' && comparableText(description).includes(ON_ITS_WAY_BACK)) return { stage: 'exception', source: 'carrier_map' };
  const mapped = state === 'E' && subStatus === 'OTHER' ? undefined : boxtalMappedStage(state);
  const worded = classifyWording(description, 'in_transit');
  if (mapped === 'in_transit' && worded.source !== 'none' && worded.stage === 'out_for_delivery') return worded;
  if (mapped) return { stage: mapped, source: 'carrier_map' };
  return worded.source === 'none' ? null : worded;
}

/**
 * What the map says about one scan: its letter's stage, the delivery round its text names under letter C, a
 * substitute relay under letter D and a return's start under letter R included. It is not told the sub-status, so
 * under letter E it says what the text does.
 */
export const statusMap: CarrierStatusMap = {
  stage: (code, wording) => (boxtalMappedStage(code) ? boxtalStage(code, wording, 'OTHER')?.stage : undefined),
  gaps: [{ code: 'Z', note: 'Boxtal labels it "Other"; the collecting carrier\'s text decides.' }],
};
