import type { CarrierResult } from '../../core/result/index.js';
import { normalizeTssSmartNumber, parseTssSmart, type TssSmartSite } from '../fynex/tssSmart.js';
import { dduExpressStage, statusMap } from './status.js';

/** DDU Express's tracking page on TSS Smart's courier build. */
export const dduExpress: TssSmartSite = {
  carrier: 'ddu-express',
  name: 'DDU Express',
  tracker: 'https://ddu-express.com/track-shipment/',
  // The page takes any tracking or reference number and DDU Express publishes no layout.
  layout: /^(?=[A-Z]*\d)[A-Z0-9]{5,30}$/,
  layoutMessage: 'DDU Express tracks numbers of 5 to 30 letters and digits',
  stage: dduExpressStage,
  statusMap,
};

export function normalizeDduExpressNumber(raw: string): string {
  return normalizeTssSmartNumber(raw, dduExpress);
}

/** DDU Express's tracking page for one number. */
export function parseDduExpress(html: string, raw: string): CarrierResult {
  return parseTssSmart(html, raw, dduExpress);
}
