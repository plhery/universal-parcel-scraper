import { classifyWording, type ClassifiedWording, type Stage } from '../../core/status/index.js';
import type { CarrierStatusMap } from '../../core/status/statusMap.js';

/**
 * The tracker's rows, which carry no code: SpedireComodo's own steps for the order and those it
 * copies from the courier. Only statuses seen on the tracker are mapped.
 */
const STATUSES: ReadonlyMap<string, Stage> = new Map([
  ['ordine non modificabile', 'registered'],
  ['ricevuto', 'registered'],
  ['confermato', 'registered'],
  ['in ritiro', 'registered'],
  ['ritirato', 'accepted'],
  ['spedizione partita', 'in_transit'],
  ["la spedizione e' stata messa in consegna", 'out_for_delivery'],
  ["la spedizione e' stata consegnata al destinatario", 'delivered'],
]);

const key = (wording: string) => wording.toLocaleLowerCase('it-IT').replace(/[’‘`´]/g, "'").replace(/\s+/g, ' ').trim();

/** The stage the map gives a status, if it knows it. */
export function spedireComodoStatusStage(wording: string): Stage | undefined {
  return STATUSES.get(key(wording));
}

/** A row's stage: the map, else the shared wording rules, else nothing. */
export function spedireComodoStage(wording: string): ClassifiedWording | null {
  const mapped = spedireComodoStatusStage(wording);
  if (mapped) return { stage: mapped, source: 'carrier_map' };
  const worded = classifyWording(wording, 'in_transit');
  return worded.source === 'none' ? null : worded;
}

/** What the map says about one status, by its wording. */
export const statusMap: CarrierStatusMap = {
  stage: (_code, wording) => spedireComodoStatusStage(wording),
  gaps: [],
};
