import type { CarrierStatusMap } from '../../core/status/statusMap.js';
import { statusMap as boxNow } from '../box-now/status.js';
import { statusMap as hub } from '../mbe-it/status.js';

/** BOX NOW's codes, which its scans come with, and the wordings and codes the MBE hub gives for the other couriers. */
export const statusMap: CarrierStatusMap = {
  stage: (code, wording) => boxNow.stage(code, wording) ?? hub.stage(code, wording),
  gaps: [...boxNow.gaps ?? [], ...hub.gaps ?? []],
};
