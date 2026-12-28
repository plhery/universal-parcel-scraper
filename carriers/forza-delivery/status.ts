import { classifyWording, type ClassifiedWording, type Stage } from '../../core/status/index.js';
import { normalizeStatusWording, type CarrierStatusMap } from '../../core/status/statusMap.js';

/**
 * The stage ids of Forza's milestones, the page's code for each scan. Only
 * ids seen in replies are mapped; another id falls to the wording rules, as
 * does an incident whose wording is not one seen.
 */
const CODES: ReadonlyMap<string, Stage> = new Map([
  ['15', 'registered'], // Generado: the guía was created.
  ['1', 'registered'], // Solicitado: the sender asked for the collection.
  ['2', 'accepted'], // Recolectado: collected from the sender.
  ['11', 'in_transit'], // Arribó a las instalaciones: arrived at a Forza facility.
  ['10', 'in_transit'], // En Inventario: in a facility's stock.
  ['19', 'in_transit'], // En Tránsito: between facilities.
  ['20', 'in_transit'], // Traslado a Express Center: moved to one of its counters, after a round too.
  ['4', 'out_for_delivery'], // En ruta: on the courier's round, the last scan before the delivery.
  ['5', 'delivered'], // Entregado.
  ['22', 'delivered'], // Entregado En Express Center: handed over at one of its counters.
]);

// Collected, in stock, received at an Express Center and left in a drop box: each can be the first scan of a parcel in
// Forza's hands, and comes again, or later, on one it already moves.
const TAKEN_IN = new Set(['2', '10', '21', '51']);
/** Depositado en buzón: left in a drop box, by the sender as far as seen; it never says who has the parcel after a move. */
const DROP_BOX = '51';
const MOVED = new Set(['11', '19', '20', '4', '5', '22']);

/**
 * A scan of a parcel taken in, by the scans before it, newest first: the first is Forza's acceptance and the later ones
 * movement, but for a drop box's after a move, which says nothing. Undefined for any other scan.
 */
export function forzaTakenIn(code: string, older: readonly string[]): Stage | null | undefined {
  if (!TAKEN_IN.has(code)) return undefined;
  if (code === DROP_BOX) return older.some((other) => MOVED.has(other)) ? null : 'accepted';
  return older.some((other) => TAKEN_IN.has(other) || MOVED.has(other)) ? 'in_transit' : 'accepted';
}

// An incident on the round (45) and a validated one (50) give their reason after the title's dash or colon, and at times
// again as the description: only those seen are mapped.
const INCIDENTS: ReadonlyMap<string, ReadonlyArray<readonly [RegExp, Stage]>> = new Map([
  // The round's failed attempt, whatever its reason.
  ['45', [[/^incidencia en ruta: intento de entrega fallida(?: -|:|$)/, 'failed_attempt']]],
  ['50', [
    // The delivery address's data is wrong, reported after the round: the parcel waits until the address is put right.
    [/^incidencia validada - datos de dirección de entrega incorrectos(?::|$)/, 'exception'],
    // The recipient asked for another day, in the minute of the attempt it explains: the next round follows.
    [/^incidencia validada(?: -|:) destinatario solicita otra fecha de entrega(?::|$)/, 'failed_attempt'],
  ]],
]);

/** The stage Forza's stage ids give a scan, and an incident's reason. */
export function forzaMappedStage(code: string, wording = ''): Stage | undefined {
  const incidents = INCIDENTS.get(code);
  if (!incidents) return CODES.get(code);
  const reason = normalizeStatusWording(wording);
  return incidents.find(([pattern]) => pattern.test(reason))?.[1];
}

/** A scan's stage: its stage id, else the shared wording rules, else nothing, which keeps it visible for review. */
export function forzaStage(code: string, wording: string): ClassifiedWording | null {
  if (statusMap.gaps.some((gap) => gap.code === code)) return null;
  const mapped = forzaMappedStage(code, wording);
  if (mapped) return { stage: mapped, source: 'carrier_map' };
  const worded = classifyWording(wording, 'in_transit');
  return worded.source === 'none' ? null : worded;
}

const TAKEN_IN_NOTE = "acceptance when it is the first scan in Forza's hands, else movement, by the scans before it.";

export const statusMap: CarrierStatusMap = {
  stage: (code, wording) => (code ? forzaMappedStage(code, wording) : undefined),
  gaps: [
    { code: '21', note: `Recibido En Express Center, at one of Forza's counters: ${TAKEN_IN_NOTE}` },
    { code: DROP_BOX, note: 'Depositado en buzón, by the sender: acceptance before the parcel moves, else no step, and never a delivery.' },
    { code: '25', note: 'COD pagado: the cash on delivery paid out to the sender, after the delivery. It moves nothing.' },
  ],
};
