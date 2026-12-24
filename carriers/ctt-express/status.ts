import type { ClassifiedStatus } from '../../core/status/index.js';
import { normalizeStatusWording, type CarrierStatusMap } from '../../core/status/statusMap.js';

/** The steps CTT Portugal takes on a parcel bound for Portugal: its rounds, a failed attempt, a pickup point's availability and the delivery. */
export const PORTUGAL_LEG: ReadonlySet<string> = new Set(['1500', '1600', '2100', '2310', '2900']);

const codes: Record<string, ClassifiedStatus> = {
  '0000': { status: 'pending', stage: 'registered' },
  // The sender is to leave the parcel at a Punto Collectt, then has: a courier collects it there (0500).
  '0020': { status: 'pending', stage: 'registered' },
  '0030': { status: 'in_transit', stage: 'accepted' },
  '0500': { status: 'in_transit', stage: 'accepted' },
  '0600': { status: 'exception', stage: 'exception' },
  '1000': { status: 'in_transit', stage: 'in_transit' },
  // The international leg is still upstream: CTT Express has not received the parcel.
  '3900': { status: 'pending', stage: 'registered' },
  '1500': { status: 'out_for_delivery', stage: 'out_for_delivery' },
  '1600': { status: 'exception', stage: 'exception' },
  // Held at the depot after a failed delivery, until a new round or a return.
  '1700': { status: 'exception', stage: 'exception' },
  // "Nuevo reparto": a new round planned, which the official widget groups with 1500. The parcel waits at the depot:
  // the round itself (1500) follows an hour or more later, after a failed attempt the next day.
  '2400': { status: 'in_transit', stage: 'in_transit' },
  '2310': { status: 'in_transit', stage: 'ready_for_pickup' },
  // "Recogerán en Delegación": the delivery failed and the recipient is to collect the parcel
  // from the delivery office. It comes at the delivery partner's failed attempt, before the
  // parcel is ready to collect.
  '2900': { status: 'exception', stage: 'failed_attempt' },
  // The widget explicitly says the parcel is on its way back to the sender.
  '2500': { status: 'exception', stage: 'exception' },
  '2700': { status: 'exception', stage: 'returned' },
  '2100': { status: 'delivered', stage: 'delivered' },
  '2110': { status: 'delivered', stage: 'delivered' },
};

/**
 * The reasons of a delivery incident (1600) that say more than the code, by the incident type the
 * reply gives and the text the official app shows for it. The other reasons (a wrong address, a
 * refusal, missing papers, a vehicle breakdown, a wrong route) are the exception the code is.
 */
const incidents: readonly { type: string | null; reason: string; status: ClassifiedStatus }[] = [
  { type: '2_INCT', reason: 'no pudimos contactar contigo', status: { status: 'exception', stage: 'failed_attempt' } },
  // The delivery is put off to a new round, as 2400 says it.
  { type: '101_INCT', reason: 'envío programado para nuevo reparto', status: { status: 'in_transit', stage: 'in_transit' } },
  // Told by its text alone: a local holiday puts the delivery off, and the new round follows by itself.
  { type: null, reason: 'envío demorado por festivo local', status: { status: 'in_transit', stage: 'in_transit' } },
];

/** A scan's status by its code and, for a delivery incident, its type or the reason in its wording. */
export function classifyCttExpressStatus(code: string, incidentType = '', wording = ''): ClassifiedStatus | undefined {
  if (code === '1600') {
    // The note of the delivery can follow the reason in brackets.
    const words = normalizeStatusWording(wording.replace(/ \([^()]*\)$/, ''));
    const incident = incidents.find(({ type, reason }) => type === incidentType || words.endsWith(`: ${reason}`));
    if (incident) return incident.status;
  }
  return Object.hasOwn(codes, code) ? codes[code] : undefined;
}

/**
 * What the map says about one scan: its code, and a delivery incident's reason, as the adapter reads them. After the turn back to
 * the sender (2500) the adapter reads a delivery as the return, which the code alone does not show.
 */
export const statusMap: CarrierStatusMap = { stage: (code, wording) => (code ? classifyCttExpressStatus(code, '', wording)?.stage : undefined), gaps: [] };
