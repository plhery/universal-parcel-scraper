import type { Stage } from '../../core/status/index.js';
import type { CarrierStatusMap } from '../../core/status/statusMap.js';
import statuses from './statuses.json' with { type: 'json' };

/** Global Express Logistics's status codes, as its tracking page's script names them. */
interface Entry { readonly code: string; readonly stage: string }

const STAGES = new Map<string, Stage>((statuses.entries as readonly Entry[]).map(({ code, stage }) => [code, stage as Stage]));

export const globalExpressStage = (code: string): Stage | undefined => STAGES.get(code);

export const statusMap: CarrierStatusMap = {
  stage: (code) => (code ? STAGES.get(code) : undefined),
  gaps: [],
};
