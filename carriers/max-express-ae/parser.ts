import type { CarrierResult } from '../../core/result/index.js';
import { normalizeTssSmartNumber, parseTssSmart, type TssSmartSite } from '../fynex/tssSmart.js';
import { maxExpressStage, statusMap } from './status.js';

/** MAX Express's tracking page on TSS Smart's courier build. */
export const maxExpress: TssSmartSite = {
  carrier: 'max-express-ae',
  name: 'MAX Express',
  tracker: 'https://maxexuae.com/tracking/',
  // The page takes any tracking, reference or booking number and MAX Express publishes no layout.
  layout: /^(?=[A-Z]*\d)[A-Z0-9]{5,30}$/,
  layoutMessage: 'MAX Express tracks numbers of 5 to 30 letters and digits',
  stage: maxExpressStage,
  statusMap,
};

export function normalizeMaxExpressNumber(raw: string): string {
  return normalizeTssSmartNumber(raw, maxExpress);
}

/** MAX Express's tracking page for one number. */
export function parseMaxExpress(html: string, raw: string): CarrierResult {
  return parseTssSmart(html, raw, maxExpress);
}
