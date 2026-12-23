import { languageStageStatus, trackingLanguageStage, type ClassifiedStatus } from '../../core/status/index.js';
import type { CarrierStatusMap } from '../../core/status/statusMap.js';

/** A label or place without accents, in capitals, with single spaces. */
export function comparable(value: string): string {
  return value.normalize('NFD').replace(/[̀-ͯ]/g, '').toUpperCase().replace(/\s+/g, ' ').trim();
}

// The destination agency's reads: on arrival, and again as it loads the van for the round:
// "LECTURA EN AGENCIA DESTINO …" or "LEIDO EN DESTINO".
export const AGENCY_READ = /^(?:LECTURA EN AGENCIA DESTINO\b|LEIDO EN DESTINO$)/;

// TIPSA's history labels, as the shipment page lists them.
const LABELS = new Map<string, ClassifiedStatus>([
  ['PENDIENTE DE ENTREGAR A TIPSA', { status: 'pending', stage: 'registered' }],
  ['TRANSITO', { status: 'in_transit', stage: 'in_transit' }],
  ['LEIDO EN DESTINO', { status: 'in_transit', stage: 'in_transit' }],
  ['REPARTO', { status: 'out_for_delivery', stage: 'out_for_delivery' }],
  ['AUSENTE', { status: 'exception', stage: 'failed_attempt' }],
  // Delivery asked for at another address: the parcel is rerouted.
  ['SOLICITADA EN OTRA DIRECCION', { status: 'in_transit', stage: 'in_transit' }],
  // Data missing from or wrong in the address, noted on the round before another one.
  ['FALTAN DATOS / DATOS INCORRECTOS', { status: 'exception', stage: 'failed_attempt' }],
  ['DIRECCION INCORRECTA', { status: 'exception', stage: 'failed_attempt' }],
  // The address was found closed on the round.
  ['CERRADO', { status: 'exception', stage: 'failed_attempt' }],
  // The round ended before the courier reached the parcel, which goes back to the agency for another day: a delay on
  // TIPSA's side, nobody tried the recipient.
  ['REPROGRAMADA: FALTA DE TIEMPO', { status: 'in_transit', stage: 'in_transit' }],
  // TIPSA's system closing a round that ended without a result, before the next one.
  ['CADUCADO', { status: 'in_transit', stage: 'in_transit' }],
  // Between hub scans, before the destination agency reads the parcel.
  ['PENDIENTE DE LLEGADA', { status: 'in_transit', stage: 'in_transit' }],
  // Held at the agency after a missed round, both lines at the same minute.
  ['DISPONIBLE', { status: 'out_for_delivery', stage: 'ready_for_pickup' }],
  ['PENDIENTE DE RECOGER EN TIPSA', { status: 'out_for_delivery', stage: 'ready_for_pickup' }],
  ['ENTREGADO', { status: 'delivered', stage: 'delivered' }],
]);

/** A label's stage: TIPSA's own vocabulary first, then the shared Spanish and Portuguese wording rules. */
export function tipsaStatus(label: string): ClassifiedStatus | undefined {
  const key = comparable(label);
  // The destination agency's name follows ("LECTURA EN AGENCIA DESTINO EJEMPLO 01").
  if (/^LECTURA EN AGENCIA DESTINO\b/.test(key)) return { status: 'in_transit', stage: 'in_transit' };
  // The note a delivery was recorded with follows its label in brackets.
  const known = LABELS.get(key.replace(/^(ENTREGADO) \(.*\)$/, '$1'));
  if (known) return known;
  const worded = trackingLanguageStage(label);
  return worded ? { status: languageStageStatus(worded), stage: worded } : undefined;
}

/**
 * What the map says about one history label, the only key a scan has: TIPSA's
 * own labels, else the shared wording rules the adapter reads them with. An
 * agency read is in transit, but one after the round on its day keeps the round's
 * stage as a notice, so a stored read's stage depends on the scans before it and
 * the map gives none.
 */
export const statusMap: CarrierStatusMap = {
  stage: (code, wording) => (code || AGENCY_READ.test(comparable(wording)) ? undefined : tipsaStatus(wording)?.stage),
  gaps: [],
  gapNote: (code, wording) => (!code && AGENCY_READ.test(comparable(wording))
    ? 'The destination agency reading the parcel: in transit on its arrival, and in the round\'s stage when read again as the van '
      + 'is loaded, so its stage comes from the scans before it.' : undefined),
};
