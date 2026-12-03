import { normalizeStatusWording, type CarrierStatusMap, type IntentionalStatusGap } from '../../core/status/statusMap.js';
import statuses from './statuses.json' with { type: 'json' };

/**
 * ShaQ Express's steps carry only their name and description, which the shared rules stage. Its map stages none of
 * its own and names the tracker's not-found message, which is not a scan.
 */
interface Entry { readonly wording: string; readonly stage?: string; readonly note: string }

const gaps: IntentionalStatusGap[] = (statuses.entries as readonly Entry[])
  .filter((entry) => !entry.stage)
  .map(({ wording, note }) => ({ wording: normalizeStatusWording(wording), note }));

export const statusMap: CarrierStatusMap = {
  stage: () => undefined,
  gaps,
};
