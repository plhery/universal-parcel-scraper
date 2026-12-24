import type { ClassifiedStatus } from '../../core/status/index.js';
import type { CarrierStatusMap } from '../../core/status/statusMap.js';

export function estafetaWording(value: string): string {
  return value.normalize('NFD').replace(/\p{Diacritic}/gu, '').trim().toLowerCase();
}

const WORDINGS = new Map<string, ClassifiedStatus>([
  ['entregado', { status: 'delivered', stage: 'delivered' }],
  ['en proceso de entrega a domicilio', { status: 'out_for_delivery', stage: 'out_for_delivery' }],
  ['en transito', { status: 'in_transit', stage: 'in_transit' }],
  ['en proceso de entrega a oficina', { status: 'in_transit', stage: 'in_transit' }],
  ['disponible en oficina', { status: 'in_transit', stage: 'ready_for_pickup' }],
  ['recibido por estafeta', { status: 'in_transit', stage: 'accepted' }],
  ['carga demorada por bloqueo o accidente externo en via federal', { status: 'in_transit', stage: 'in_transit' }],
  ['pendiente programacion para salida a ruta (ver fecha programada de entrega )', { status: 'in_transit', stage: 'in_transit' }],
]);

// A notice that the delivery may run late, with its cause: "Posible demora en la entrega por …".
const DELAY_NOTICE = /^posible demora en la entrega\b/;
// The hub marks the parcel fragile or for special handling: how it is handled, not where it is.
const HANDLING_NOTICE = 'item fragil o de manejo especial';
// The customer opened a report with Estafeta, as on a parcel shown as delivered: a note of their call, not a scan.
const CUSTOMER_REPORT = 'reporte generado por el cliente';

/** The notice that holds a parcel until it is scheduled for a round. */
export function estafetaRoundNotice(description: string): boolean {
  return estafetaWording(description).startsWith('pendiente programacion para salida a ruta');
}

/** A notice the summary never shows as its step: the wait for a round, a delay with its cause, or how to handle the parcel. */
export function estafetaNotice(description: string): boolean {
  const wording = estafetaWording(description);
  return estafetaRoundNotice(description) || wording.startsWith('carga demorada por ') || DELAY_NOTICE.test(wording) || wording === HANDLING_NOTICE;
}

/** A customer's own report to Estafeta, which can stand after any scan, the delivery too. The summary never dates it. */
export function estafetaCustomerReport(description: string): boolean {
  return estafetaWording(description) === CUSTOMER_REPORT;
}

export function estafetaStatus(wording: string): ClassifiedStatus | undefined {
  const normalized = estafetaWording(wording);
  if (/^.+ llegada a centro operativo plaza destino$/.test(normalized)) return { status: 'in_transit', stage: 'in_transit' };
  // The sender's drop-off at an office, named by its address, at the minute of "Recibido por Estafeta".
  if (/^envio recibido en oficina \S/.test(normalized)) return { status: 'in_transit', stage: 'accepted' };
  return WORDINGS.get(normalized);
}

/** What the map says about one scan: its Spanish wording, as the parser reads it. */
export const statusMap: CarrierStatusMap = {
  stage: (_code, wording) => estafetaStatus(wording)?.stage,
  gaps: [],
  gapNote: (_code, wording) => DELAY_NOTICE.test(estafetaWording(wording))
    ? 'A notice that the delivery may run late, with its cause: not a step, so the parcel keeps the stage it had.'
    : estafetaWording(wording) === HANDLING_NOTICE
      ? 'The hub marks the parcel fragile or for special handling: not a step, so the parcel keeps the stage it had.'
      : estafetaCustomerReport(wording)
        ? 'The customer opened a report with Estafeta, after the delivery too: not a step, so the parcel keeps the stage it had.' : undefined,
};
