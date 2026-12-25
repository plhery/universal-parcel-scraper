import { classifyWording, type ClassifiedWording, type Stage } from '../../core/status/index.js';
import type { CarrierStatusMap } from '../../core/status/statusMap.js';

/** Upper case, without accents and with single spaces, as the scans are compared. */
function comparable(wording: string): string {
  return wording.normalize('NFD').replace(/\p{Diacritic}/gu, '').toUpperCase().replace(/\s+/g, ' ').trim();
}

/**
 * The tracker's scan wordings. Only wordings seen on the page are mapped;
 * another falls to the shared wording rules.
 */
const WORDINGS: ReadonlyMap<string, Stage> = new Map([
  ['MERCANCIA RECOGIDA', 'accepted'], // Collected from the sender; after a scan in transit the parser reads a branch receiving it.
  ['EN TRANSITO INTERNACIONAL / IN INTERNATIONAL TRANSIT', 'in_transit'],
  ['SALIDA EN RUTA NACIONAL', 'in_transit'], // Left on the line haul to the delivering branch.
  ['MERCANCIA EN CAMINO', 'in_transit'], // On its way, minutes before the delivering branch has it.
  ['EL ENVIO HA LLEGADO A TU DELEGACION MAS CERCANA', 'in_transit'], // At the delivering branch.
  ['TU ENVIO ESTA EN REPARTO', 'out_for_delivery'],
  ['HAS SIDO AUSENTE', 'failed_attempt'], // The recipient was not in.
  ['DIRECCION INCORRECTA - FALTAN DATOS', 'failed_attempt'], // The address lacks details; the parcel goes out again.
  // The same attempt without the reason's detail, after the round: once the recipient corrects the address, it goes out again.
  ['DIRECCION INCORRECTA', 'failed_attempt'],
  ['ORDENADA DEVOLUCION', 'exception'], // The sender or Sending orders the parcel back after its failed rounds.
  ['EL ENVIO HA SIDO ENTREGADO', 'delivered'],
  ['ENTREGADA PDA', 'delivered'], // Recorded on the courier's handheld; the progress rail's end phase reads "Entregada".
]);

// The recipient's own changes record an instruction, not a movement: the
// parcel keeps the stage of the scan before it.
const NOTICES: ReadonlyMap<string, string> = new Map([
  ['DIRECCION CORREGIDA POR EL DESTINATARIO', 'The recipient corrected the address; it moves nothing.'],
  ['INDICACION WEB - ENTREGA EN VECINO', 'The recipient asked on the web for delivery to a neighbour; it moves nothing.'],
]);

/** The receipt beside a delivery, "Recibido" and the name of whoever took the parcel. */
const RECEIPT = /^RECIBIDO(?:\s|$)/;

/**
 * The progress rail's phases, from the page's `estado`. Collection,
 * transit and delivery round are coarser than the scans and are not read; a
 * delivered parcel, one written off as missing ("falta definitiva") and one
 * that goes back ("devuelta") are the carrier's own end states. The last stands
 * from the scan that orders the return on, before the sender has the parcel.
 */
const PHASES: ReadonlyMap<string, Stage> = new Map([
  ['ENTR', 'delivered'],
  ['FALT', 'exception'],
  ['DEVU', 'exception'],
]);

// A provider's English for the tracker's scans, at the same minute as the
// tracker's own. A relayed scan keeps the tracker's wording, so both copies
// read alike.
const RELAYED: ReadonlyMap<string, string> = new Map([
  ['RECEPTION IN THE DELEGATION', 'Mercancia recogida'],
  ['OUT IN NATIONAL ROUTE', 'Salida en ruta nacional'],
]);

/** The stage Sending's wording gives a scan. */
export function sendingMappedStage(wording: string): Stage | undefined {
  return WORDINGS.get(comparable(wording));
}

/** The stage and stored wording of a scan an aggregator relays from Sending's tracker. */
export function sendingScan(label: string): { stage: Stage; wording: string } | undefined {
  const wording = RELAYED.get(comparable(label)) ?? label;
  const stage = sendingMappedStage(wording);
  return stage && { stage, wording };
}

export function isSendingNotice(wording: string): boolean {
  return NOTICES.has(comparable(wording));
}

export function isSendingReceipt(wording: string): boolean {
  return RECEIPT.test(comparable(wording));
}

/** Whoever took the parcel, as the receipt names them. */
export function sendingReceiver(wording: string): string {
  const name = wording.replace(/^\s*recibido(?:\s+por\b)?[\s:]*/iu, '').trim();
  return /\p{L}/u.test(name) ? name : '';
}

/** The end state a rail phase declares, if any. */
export function sendingPhaseStage(phase: string): Stage | undefined {
  return PHASES.get(phase);
}

/** Whether a rail phase says the parcel goes back to its sender. */
export const sendingGoesBack = (phase: string): boolean => phase === 'DEVU';

/** A scan's stage: its wording, else the shared wording rules, else nothing. */
export function sendingStage(wording: string): ClassifiedWording | null {
  const mapped = sendingMappedStage(wording);
  if (mapped) return { stage: mapped, source: 'carrier_map' };
  if (isSendingNotice(wording)) return null;
  const worded = classifyWording(wording, 'in_transit');
  return worded.source === 'none' ? null : worded;
}

/** The scans carry no codes: the map reads their wording. Notices are left without a stage on purpose. */
export const statusMap: CarrierStatusMap = {
  stage: (code, wording) => (code ? undefined : sendingScan(wording)?.stage),
  gaps: [...NOTICES].map(([wording, note]) => ({ wording: wording.toLowerCase(), note })),
};
