import type { Stage } from '../../core/status/index.js';
import { normalizeStatusWording, type CarrierStatusMap } from '../../core/status/statusMap.js';
import statuses from './statuses.json' with { type: 'json' };

/**
 * The task's status codes, with the page's sentence for each, and the page's steps, with the stage each
 * gives, as statuses.json records them.
 */
const CODES = statuses.entries.filter((entry) => entry.code !== undefined);
const CODE_STAGES: ReadonlyMap<string, Stage> = new Map(CODES.map((entry) => [entry.code, entry.stage as Stage]));
const SENTENCES: ReadonlyMap<string, string> = new Map(CODES
  .filter((entry) => entry.wording.endsWith('.'))
  .map((entry) => [entry.code, entry.wording]));
const STEPS: ReadonlyMap<string, Stage> = new Map(statuses.entries
  .filter((entry) => entry.code === undefined)
  .map((entry) => [normalizeStatusWording(entry.wording), entry.stage as Stage]));

/** The page's steps, each dated by a time of the task. */
export const STEP = {
  warehouse: 'Producto en bodega',
  assigned: 'Transportador asignado',
  going: 'En tránsito',
  arrived: 'En el sitio de entrega',
  delivered: 'Entregado',
  returned: 'Devolución',
  rescheduled: 'Reprogramación',
} as const;

/** The stage a task's status code gives, if the map knows it. */
export const liftitCodeStage = (code: string): Stage | undefined => CODE_STAGES.get(code);

/** The page's sentence for a status code, if it has one. */
export const liftitSentence = (code: string): string | undefined => SENTENCES.get(code);

/** The stage of one of the page's steps. */
export const liftitStepStage = (step: string): Stage | undefined => STEPS.get(normalizeStatusWording(step));

export const statusMap: CarrierStatusMap = {
  stage: (code, wording) => (code ? liftitCodeStage(code) : STEPS.get(wording)),
  gaps: [],
};
