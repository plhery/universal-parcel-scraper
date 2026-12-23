import { classifyWording, type ClassifiedWording, type Stage } from '../../core/status/index.js';
import type { CarrierStatusMap } from '../../core/status/statusMap.js';

/** The history's state codes (`CodigoEstadoHistorico`). Only codes seen on the tracker are mapped. */
const CODES: ReadonlyMap<string, Stage> = new Map([
  ['1', 'delivered'],
  ['4', 'accepted'],
  ['7', 'in_transit'],
  ['8', 'out_for_delivery'],
]);

/**
 * The guide's current state (`EstadoActual`), which carries no code: the one seen on the tracker,
 * those the help page explains and those the tracking page's script names.
 */
const STATES: ReadonlyMap<string, Stage> = new Map([
  ['preparando paquete', 'registered'],
  ['en proceso de retiro', 'registered'],
  ['en origen', 'accepted'],
  ['en tránsito', 'in_transit'],
  ['en viaje', 'in_transit'],
  ['en destino', 'in_transit'],
  ['entregada', 'delivered'],
  // The sender has the parcel back at "Devuelta" only.
  ['solicitada para devolución', 'exception'],
  ['en devolución', 'exception'],
  ['devuelta', 'returned'],
  ['anulada', 'exception'],
]);

const key = (wording: string) => wording.toLocaleLowerCase('es-AR').replace(/\s+/g, ' ').trim();

/** The stage the map gives a history code, if it knows it. */
export function andesmarCodeStage(code: string): Stage | undefined {
  return CODES.get(code.trim());
}

/** The stage the map gives a current state, if it knows it. */
export function andesmarStateStage(wording: string): Stage | undefined {
  return STATES.get(key(wording));
}

/** A history row's stage: its code, else the shared wording rules, else nothing. */
export function andesmarStage(code: string, wording: string): ClassifiedWording | null {
  const mapped = code ? andesmarCodeStage(code) : andesmarStateStage(wording);
  if (mapped) return { stage: mapped, source: 'carrier_map' };
  const worded = classifyWording(wording, 'in_transit');
  return worded.source === 'none' ? null : worded;
}

/** What the map says about one status: by its history code when it has one, else by its wording. */
export const statusMap: CarrierStatusMap = {
  stage: (code, wording) => (code ? andesmarCodeStage(code) : andesmarStateStage(wording)),
  gaps: [],
};
