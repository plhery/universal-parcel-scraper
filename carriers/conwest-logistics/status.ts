import type { Stage } from '../../core/status/index.js';
import type { CarrierStatusMap } from '../../core/status/statusMap.js';
import statuses from './statuses.json' with { type: 'json' };

/**
 * Conwest Logistics's scan codes, as the home page's script shows them: Preadvice, In transit or Delivered. The page
 * shows any other code as Preadvice on an "In transit" progress bar, which says nothing, so it keeps no stage.
 */
interface Entry { readonly code: string; readonly stage: string }

const STAGES = new Map<string, Stage>((statuses.entries as readonly Entry[]).map(({ code, stage }) => [code, stage as Stage]));

export const conwestStage = (code: string): Stage | undefined => STAGES.get(code);

export const statusMap: CarrierStatusMap = {
  stage: (code) => (code ? STAGES.get(code) : undefined),
  gaps: [],
};
