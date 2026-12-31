import { classifyWording, type ClassifiedWording, type Stage } from '../../core/status/index.js';
import { normalizeStatusWording, type CarrierStatusMap } from '../../core/status/statusMap.js';

/**
 * The tracking service's state codes, the same for the shipment's current
 * state and each scan. `stored` is left out: the app gives it no milestone of
 * its own, so its sentence decides.
 */
export const GLS_SPAIN_STATES: Readonly<Record<string, Stage>> = {
  dataReceived: 'registered',
  // Collected from the sender.
  picked: 'accepted',
  onTransit: 'in_transit',
  onDelivery: 'out_for_delivery',
  delivered: 'delivered',
  // Part of a shipment of several parcels is still on its way.
  partiallyDelivered: 'in_transit',
  returned: 'returned',
  // On its way back to the sender.
  onReturn: 'exception',
  destroyed: 'exception',
  retained: 'exception',
  broken: 'exception',
  // Sent on to another address or depot.
  rechannelized: 'in_transit',
  // Left at a GLS point, then booked in by it with the collection code and deadline the app shows.
  deliveredOnParcel: 'ready_for_pickup',
  receivedOnParcel: 'ready_for_pickup',
  canceled: 'exception',
  incidence: 'exception',
  // A collection from the recipient, such as a return, waiting for the driver.
  pickupPending: 'registered',
  pickupIncidence: 'exception',
};

/** The state of a parcel sent on to another address or depot. */
export const GLS_SPAIN_SENT_ON = 'rechannelized';

/** The state of a parcel on its way back to the sender. */
export const GLS_SPAIN_WAY_BACK = 'onReturn';

/**
 * Incidence sentences in the service's English, mapped whole. An incidence
 * covers a missed delivery as much as a refusal; others stay exceptions.
 */
export const GLS_SPAIN_INCIDENCES: Readonly<Record<string, Stage>> = {
  Absent: 'failed_attempt',
  // The driver could not deliver at the address.
  'Delivery point non available': 'failed_attempt',
  'Refused by the consignee': 'exception',
  // No round on the holiday; the next one follows by itself.
  'Public holiday at destination': 'in_transit',
  Holiday: 'in_transit',
};

// Sent on to a GLS point, followed by the point's name: under an incidence's code, or the collection's.
const REDIRECTED = /^shipment redirected to gls point /;
// Sent under the round's code and an incidence's too: the delivery is planned for the next day, so the parcel is on no round.
const NEXT_DAY = /^next day scheduled delivery(?: \(.*\))?$/;
const INCIDENCES = new Map(Object.entries(GLS_SPAIN_INCIDENCES).map(([wording, stage]) => [normalizeStatusWording(wording), stage]));

/** The stage a state code gives, with the sentence an incidence needs. */
function mappedStage(code: string | null, wording: string): Stage | undefined {
  if (!code || !Object.hasOwn(GLS_SPAIN_STATES, code)) return undefined;
  if ((code === 'onDelivery' || code === 'incidence') && NEXT_DAY.test(wording)) return 'in_transit';
  if ((code === 'picked' || code === 'incidence') && REDIRECTED.test(wording)) return 'in_transit';
  if (code !== 'incidence') return GLS_SPAIN_STATES[code];
  // The reason follows the sentence in brackets.
  return INCIDENCES.get(wording) ?? INCIDENCES.get(wording.replace(/ \(.*\)$/, '')) ?? GLS_SPAIN_STATES[code];
}

/** The stage of a state code and its sentence: the map first, then the shared wording rules. */
export function glsSpainStage(code: string, sentence: string): ClassifiedWording | null {
  const mapped = mappedStage(code, normalizeStatusWording(sentence));
  if (mapped) return { stage: mapped, source: 'carrier_map' };
  const worded = classifyWording(sentence, 'in_transit');
  return worded.source === 'none' ? null : worded;
}

export const statusMap: CarrierStatusMap = {
  stage: mappedStage,
  gaps: [{
    code: 'stored',
    note: 'Held at a GLS depot. The app gives the state no milestone of its own, so the scan\'s sentence decides.',
  }],
};
