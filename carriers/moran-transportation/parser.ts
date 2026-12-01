import type { CarrierResult } from '../../core/result/index.js';
import { parseFactsTrace, type FactsSite } from './facts.js';
import { isEnRoute, scanStage } from './status.js';

export { maxBytes } from './facts.js';

export const site: FactsSite = { provider: 'moran-transportation', code: 'mor', number: /^\d{10}$/, scanStage, isEnRoute };

export function parseTracking(xml: string, number: string, httpStatus: number): CarrierResult {
  return parseFactsTrace(site, xml, number, httpStatus);
}
