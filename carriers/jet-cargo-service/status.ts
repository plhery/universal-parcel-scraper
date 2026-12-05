import type { Stage } from '../../core/status/index.js';
import { normalizeStatusWording, type CarrierStatusMap } from '../../core/status/statusMap.js';
import statuses from './statuses.json' with { type: 'json' };

/** The four steps of the tracker's timeline, in order, with the order's date field each shows and where it happens. */
export const MILESTONES = [
  { wording: 'Registrado en Origen', field: 'fecharegistro', at: 'origin' },
  { wording: 'Despachado a destino', field: 'fd', at: 'origin' },
  { wording: 'Recepcionado en agencia destino', field: 'fdd', at: 'destination' },
  { wording: 'Entregado al Consignatario', field: 'fecharecepcion', at: 'destination' },
].map((milestone) => ({ ...milestone, stage: stageOf(milestone.wording)! }));

/** The heading the tracker puts over the reasons a delivery failed. */
export const NOT_DELIVERED = 'Motivo no entrega';

function stageOf(wording: string): Stage | undefined {
  const key = normalizeStatusWording(wording);
  const entry = statuses.entries.find((candidate) => normalizeStatusWording(candidate.wording) === key);
  return entry && 'stage' in entry ? entry.stage as Stage : undefined;
}

/** The stage of a step, of the order's state (`estadooperacion`) or of a reason the delivery failed. */
export function jetCargoStage(wording: string): Stage | undefined {
  if (!wording) return undefined;
  const key = normalizeStatusWording(wording);
  return key.startsWith(`${normalizeStatusWording(NOT_DELIVERED)}:`) ? stageOf(NOT_DELIVERED) : stageOf(key);
}

export const statusMap: CarrierStatusMap = {
  stage: (code, wording) => (code ? jetCargoStage(code) : undefined) ?? jetCargoStage(wording),
  gaps: [],
  wholeWording: true,
};
