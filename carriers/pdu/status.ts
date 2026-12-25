import type { Stage } from '../../core/status/index.js';
import { normalizeStatusWording, type CarrierStatusMap } from '../../core/status/statusMap.js';

/** One of PDU's states: the label its English tracking page gives it, and its stage. */
interface PduState {
  readonly label: string;
  readonly stage: Stage;
}

/**
 * The states PDU files a parcel and each of its scans under (`trackStatus`), with the labels of
 * its tracking page's English script. `DELIVERY` holds the last-mile carrier's national transit
 * as well as its round, so it stays in transit unless the scan's wording says the round began.
 */
const STATES: ReadonlyMap<string, PduState> = new Map<string, PduState>([
  ['TRANSIT', { label: 'In Transit', stage: 'in_transit' }],
  ['COLLECTING', { label: 'Being Collected', stage: 'in_transit' }],
  ['FINAL_COLLECTING', { label: 'Last-Mile Collection', stage: 'in_transit' }],
  ['DELIVERY', { label: 'Out for Delivery', stage: 'in_transit' }],
  ['DELIVERY_EXCEPTION', { label: 'Delivery Exception', stage: 'exception' }],
  ['SIGNED', { label: 'Delivered', stage: 'delivered' }],
  ['TO_BE_RETURN', { label: 'Awaiting Return', stage: 'exception' }],
  ['RETURNED', { label: 'Returned', stage: 'returned' }],
]);

/**
 * Scan wordings, after the last-mile carrier's code, whose stage is finer than their state's.
 * The shared wording rules misread some: the first scan's "not found in last mile or customs"
 * says no last-mile record exists yet, not that customs holds the parcel.
 */
export const PDU_WORDINGS: Readonly<Record<string, Stage>> = {
  'Shipment information sent to PDU.': 'registered',
  'Package not found in last mile or customs process.': 'registered',
  'Recogida en Aduanas': 'in_transit',
  'Ingreso a CEDI': 'in_transit',
  'En tránsito nacional': 'in_transit',
  'Salida a Ruta': 'out_for_delivery',
  Entregado: 'delivered',
};

const WORDINGS = new Map(Object.entries(PDU_WORDINGS).map(([wording, stage]) => [normalizeStatusWording(wording), stage]));

/** A bare code's wording, and its stage where it is finer than the state PDU files the scan under. */
interface BareCode {
  readonly wording: string;
  readonly stage?: Stage;
}

/**
 * The codes PDU passes on bare, with no wording, from Moovin, its last mile in Costa Rica, whose code for
 * its hub names it (`INMOOVIN`). A round (`INROUTE`, under `DELIVERY`) ends in a failed attempt (`FAILED`,
 * under `DELIVERY_EXCEPTION`), and the parcel goes back to the hub for the next one. `COORDINATE` comes
 * between the round and its failure, under `TRANSIT`, whose stage it keeps. `CANCEL`, under `TRANSIT` too, ends the
 * rounds: no hub scan follows it, and the parcel goes back to its sender (`RETURN`, under `RETURNED`).
 * The round's wording is not the `DELIVERY` state's label, which stays in transit.
 */
const BARE_CODES: ReadonlyMap<string, BareCode> = new Map<string, BareCode>([
  ['PREPARE', { wording: 'Shipment being prepared', stage: 'registered' }],
  ['OUTCOUNTRY', { wording: 'On its way to the destination country' }],
  ['CUSTOMSENTRY', { wording: 'Arrived at customs', stage: 'customs' }],
  ['CUSTOMSCLEARED', { wording: 'Cleared by customs' }],
  ['CUSTOMSREALEASE', { wording: 'Released by customs' }],
  ['FIRSTWAREHOUSEENTRY', { wording: "Arrived at the delivery company's warehouse" }],
  ['INMOOVIN', { wording: "At Moovin's hub" }],
  ['INROUTE', { wording: 'Out for delivery with the courier', stage: 'out_for_delivery' }],
  ['COORDINATE', { wording: 'Delivery being arranged' }],
  ['FAILED', { wording: 'Delivery attempt failed', stage: 'failed_attempt' }],
  ['CANCEL', { wording: 'Delivery cancelled', stage: 'exception' }],
  ['RETURN', { wording: 'Returned' }],
]);

/** The bare code a scan is written as, with its wording and stage, or undefined for any other text. */
export function pduBareCode(written: string): BareCode | undefined {
  return BARE_CODES.get(written.trim().toUpperCase());
}

// The bare codes' wordings, staged as the codes are.
const BARE_WORDINGS = new Map([...BARE_CODES.values()].flatMap(({ wording, stage }) => (stage ? [[normalizeStatusWording(wording), stage] as const] : [])));

/** A state's label and stage, or undefined for a name the page's script does not list. */
export function pduState(name: string): PduState | undefined {
  return STATES.get(name);
}

/** A scan's stage: its wording's or bare code's where the map knows it, else its state's. */
export function pduStage(state: string | null, wording: string): Stage | undefined {
  const normalized = normalizeStatusWording(wording);
  return WORDINGS.get(normalized) ?? BARE_WORDINGS.get(normalized) ?? pduBareCode(wording)?.stage
    ?? (state ? STATES.get(state)?.stage : undefined);
}

export const statusMap: CarrierStatusMap = {
  stage: (code, wording) => pduStage(code, wording),
  gaps: [],
};
