/**
 * The status codes of an IRIS tracker, shared by every courier on the platform.
 *
 * Each row names one of the platform's status codes beside the courier's detail. The codes below
 * were seen in a public reply of another courier on the platform (Ruta Tur's tenant): the shipment
 * documented, read by the courier's app and at the office, processed and passed to a partner
 * network, in transit, out for delivery, an incident and the delivery. Processing (`PENDIENTE DE
 * ENTRADA EN RED`, by the computer system) and the pass to a partner's platform are records
 * written seconds apart that move nothing, so they keep the stage of the scan before them. Other
 * codes fall to the shared wording rules on the row's detail, else on the code.
 */
import { classifyWording, type ClassifiedWording, type Stage } from '../../core/status/index.js';
import type { CarrierStatusMap } from '../../core/status/statusMap.js';

const CODES: Readonly<Record<string, Stage>> = {
  DOCUMENTADO: 'registered',
  // A read of the parcel by the courier's mobile app, or at the office.
  PC_APP_MENSAJERO: 'in_transit',
  PC_OFICINA: 'in_transit',
  PROCESADO: 'pending',
  TRANSMITIDO: 'pending',
  EN_TRANSITO: 'in_transit',
  EN_REPARTO: 'out_for_delivery',
  INCIDENCIA: 'exception',
  ENTREGADO: 'delivered',
};

const codeKey = (code: string): string => code.trim().toUpperCase();

/** The stage of the platform's status code, or undefined for a code not seen. */
export function irisMappedStage(code: string): Stage | undefined {
  const key = codeKey(code);
  return Object.hasOwn(CODES, key) ? CODES[key] : undefined;
}

/** A row's stage: its code as the platform names it, else the shared wording rules on its detail or code, else nothing. */
export function irisStage(code: string, detail: string): ClassifiedWording | null {
  const mapped = irisMappedStage(code);
  if (mapped) return { stage: mapped, source: 'carrier_map' };
  const worded = classifyWording(detail || codeKey(code).replaceAll('_', ' '), 'in_transit');
  return worded.source === 'none' ? null : worded;
}

/** The map leaves nothing out on purpose: a code it does not know falls to the wording rules. */
export const statusMap: CarrierStatusMap = {
  codeKey,
  stage: (code) => (code ? irisMappedStage(code) : undefined),
  gaps: [],
};
