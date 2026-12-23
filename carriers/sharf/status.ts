import type { Stage } from '../../core/status/index.js';
import { normalizeStatusWording, type CarrierStatusMap } from '../../core/status/statusMap.js';
import statuses from './statuses.json' with { type: 'json' };

/** A workflow state's code and the wording the adapter gives it, or an incident row's phrase, as statuses.json records them. */
const STAGES: ReadonlyMap<string, Stage> = new Map(statuses.entries
  .map((entry) => [`${entry.code ?? ''}|${normalizeStatusWording(entry.wording)}`, entry.stage as Stage]));

/** The wording the adapter gives each workflow state, the first statuses.json lists for its code. */
const WORDINGS: ReadonlyMap<string, string> = new Map(statuses.entries
  .flatMap((entry): [string, string][] => (typeof entry.code === 'string' ? [[entry.code, entry.wording]] : [])).reverse());

/** EAG is the drop-off at the origin Punto Sharf before the parcel moves, and its arrival at the destination one after. */
export const DROP_OFF = 'El Punto Sharf de origen ha recibido el paquete.';
export const AT_PICKUP_POINT = 'El Punto Sharf de destino ha recibido tu paquete. Ya puedes ir a recogerlo.';
/** The row the tracking page shows first, at the order's creation. */
export const CREATED = 'La orden de envío ha sido creada.';

/**
 * The phrases the tracking page's script finds in a row of the incident list, in the order it must test
 * them: a refusal before the phrase it contains. A row matching none is not shown.
 */
export const INCIDENTS: readonly string[] = [
  'NO SE ENTREGO PAQUETE', 'NO SE RECOGIO PAQUETE', 'ENTREGADO A (EN) ENTREGA EN AGENTE', 'ENTREGADO A (EN) DUEÑO/CONSIGNATARIO',
  'SE ENTREGO PAQUETE', 'SE RECOGIO PAQUETE', 'RECOGIDO A (EN)', 'TIPO RUTA.: RECOJO', 'TIPO RUTA.: ENTREGA', 'PAQUETE EN TRANSITO',
  'ASIGNADA A VALIJA',
];

/** The adapter's wording for a workflow state, or undefined for a state the script does not name. */
export const sharfWording = (code: string): string | undefined => WORDINGS.get(code);

/** The workflow states of a parcel on its way back: to the origin (ERD), or waiting there for its sender (EAD). */
const RETURNING: ReadonlySet<string> = new Set(['ERD', 'EAD']);
export const sharfReturning = (code: string): boolean => RETURNING.has(code);

/** The stage of a workflow state with its wording, or of an incident phrase without a code. */
export const sharfStage = (code: string | null, wording: string): Stage | undefined =>
  STAGES.get(`${code ?? ''}|${normalizeStatusWording(wording)}`);

export const statusMap: CarrierStatusMap = {
  stage: sharfStage,
  gaps: [],
  wholeWording: true,
};
