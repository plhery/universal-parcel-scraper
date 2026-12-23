// Both national guest APIs use these English logistics wordings and scan clocks.
import type { CarrierStatusMap } from '../../core/status/statusMap.js';
import { allegroOneSentBack, statusMap as allegroOneMap } from '../allegro-one/status.js';

/**
 * Allegro One's map but for "Parcel has been returned to the sender", which there starts the way back: no Czech history
 * has shown a scan after it, so the parcel is taken for returned.
 */
export const statusMap: CarrierStatusMap = {
  ...allegroOneMap,
  stage: (code, wording) => (!code && allegroOneSentBack(wording) ? 'returned' : allegroOneMap.stage(code, wording)),
};
