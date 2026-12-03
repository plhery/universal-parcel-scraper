import type { Stage } from '../../core/status/index.js';
import type { CarrierStatusMap } from '../../core/status/statusMap.js';
import statuses from './statuses.json' with { type: 'json' };

/**
 * Emole Express's parcel statuses, numbered 1 to 6, as the tracking page's script names them. They state the
 * parcel's status, not a scan's: scans carry only their wording, which the shared rules stage.
 */
interface Entry { readonly code: string; readonly stage: string }

const STAGES = new Map<string, Stage>((statuses.entries as readonly Entry[]).map(({ code, stage }) => [code, stage as Stage]));

export const emoleStage = (code: string): Stage | undefined => STAGES.get(code);

export const statusMap: CarrierStatusMap = {
  stage: (code) => (code ? STAGES.get(code) : undefined),
  gaps: [],
};
