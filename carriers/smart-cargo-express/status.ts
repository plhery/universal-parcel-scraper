/**
 * The guide states of Helgasys, the platform of every tracker [helgasys.ts](./helgasys.ts) reads. Each
 * row gives the state's code, `estado`, which the record's `Estado_Envio` repeats for the newest, and
 * the firm's wording of it, `estadoAlt`, which the page shows. The platform names the states and the
 * page's script reads the guide's progress from them, so the stage comes from the code.
 */
import type { Stage } from '../../core/status/index.js';
import type { CarrierStatusMap } from '../../core/status/statusMap.js';
import statuses from './statuses.json' with { type: 'json' };

const STATES: ReadonlyMap<string, Stage> = new Map(statuses.entries
  .filter((entry) => entry.stage)
  .map((entry): [string, Stage] => [entry.code, entry.stage as Stage]));

/** The stage of a Helgasys state code, or none. */
export function helgasysStage(code: string): Stage | undefined {
  const key = code.trim().toUpperCase();
  // The page's script puts every state that names DIGITADO, the guide keyed in where it was received, at its origin step.
  return STATES.get(key) ?? (key.includes('DIGITADO') ? 'accepted' : undefined);
}

/** The platform's map, for every firm whose tracker is its Helgasys host: rows are read by their code. */
export const statusMap: CarrierStatusMap = {
  stage: (code) => (code === null ? undefined : helgasysStage(code)),
  gaps: [{
    code: 'BLOQUEADO',
    note: 'A hold the tracking page shows at no step of its progress, whose reason the state does not give.',
  }],
};
