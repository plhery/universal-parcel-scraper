import type { Stage } from '../../core/status/index.js';
import { statusWordings } from '../../core/status/english.js';
import type { CarrierStatusMap } from '../../core/status/statusMap.js';
import statuses from './statuses.json' with { type: 'json' };

const WORDINGS = statusWordings(statuses.entries);

// DHL's row for the parcel at the retail outlet it names: "The shipment is available for pickup at retail outlet …".
const RETAIL_OUTLET = /^(the shipment is available for pickup at retail outlet )\S.{0,160}$/;

/**
 * The stage Lianyu International's map gives a row, by its `normalizeStatusWording` wording: the platform's own rows
 * in Chinese, which the shared rules do not read, the line's English ones and DHL's in Germany, a retail outlet's name
 * as an ellipsis. A row's kind code decides nothing; other partners' rows are left to the shared wording rules.
 */
export function lianyuStage(_code: string | null, wording: string): Stage | undefined {
  return WORDINGS.stage(wording.replace(RETAIL_OUTLET, '$1….'));
}

export const statusMap: CarrierStatusMap = { stage: lianyuStage, gaps: [] };
