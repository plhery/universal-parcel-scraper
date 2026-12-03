import type { Stage } from '../../core/status/index.js';
import { normalizeStatusWording, type CarrierStatusMap } from '../../core/status/statusMap.js';
import statuses from './statuses.json' with { type: 'json' };

/**
 * Pallex Italia's outcome types (`idTipologiaEsito`) and the progress bar's step names, as its
 * statuses.json records them from the tracking page's script.
 */
interface Entry { readonly code?: string; readonly wording: string; readonly stage?: string }

const CODES = new Map<string, Stage>();
const WORDINGS = new Map<string, Stage>();
for (const { code, wording, stage } of statuses.entries as readonly Entry[]) {
  if (!stage) continue;
  if (code === undefined) WORDINGS.set(normalizeStatusWording(wording), stage as Stage);
  else CODES.set(code, stage as Stage);
}

/** The stage of an outcome type. */
export const pallexCodeStage = (code: string): Stage | undefined => CODES.get(code);

/** The stage of one of the progress bar's step names, as an outcome's description gives it. */
export const pallexWordingStage = (wording: string): Stage | undefined => WORDINGS.get(normalizeStatusWording(wording));

export const statusMap: CarrierStatusMap = {
  stage: (code, wording) => (code ? CODES.get(code) : WORDINGS.get(wording)),
  gaps: [],
};
