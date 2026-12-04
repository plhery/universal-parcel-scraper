import type { CarrierResult } from '../../core/result/index.js';
import { gelotraSearchUrl, parseGelotra, type GelotraTenant } from './gelotra.js';
import { redecargaWordings } from './status.js';

/** Redecarga's host on Gelotra, the platform `gelotra.ts` reads. */
export const REDECARGA: GelotraTenant = {
  carrier: 'redecarga', provider: 'Redecarga', host: 'redecarga.gelotra.com', brand: 'REDECARGA S.A.S.', wordings: redecargaWordings,
};
export const SEARCH_URL = gelotraSearchUrl(REDECARGA);

export function parseTracking(html: string, number: string): CarrierResult {
  return parseGelotra(html, number, REDECARGA);
}
