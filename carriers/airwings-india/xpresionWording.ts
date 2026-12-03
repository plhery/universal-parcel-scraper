import { classifyWording, type ClassifiedWording } from '../../core/status/index.js';

/**
 * A scan's stage by the shared wording rules alone, or null: the stage of an Xpresion tenant whose
 * own scan wordings are not recorded yet. Each tenant writes its own wordings, so none is assumed.
 */
export function xpresionWordingStage(_code: string, wording: string): ClassifiedWording | null {
  const worded = classifyWording(wording, 'in_transit');
  return worded.source === 'none' ? null : worded;
}
