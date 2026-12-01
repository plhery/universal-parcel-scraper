import { normalizeTrackingNumber } from '../../core/detection/index.js';
import { InvalidInputError } from '../../core/errors/index.js';
import { ginfoAdapter, ginfoLookupUrl, type GinfoTenant } from '../hgd/ginfo.js';
import { ginfoStatus } from '../hgd/ginfoStatus.js';
import statuses from './statuses.json' with { type: 'json' };

export const PROVIDER = 'Diwuzhou International';
/** Diwuzhou International's tracking server, where its site's form posts, over plain HTTP only. */
export const DIWUZHOU_INTERNATIONAL_API = 'http://www.dwz56.com/cgi-bin/GInfo.dll';
/** The site whose tracking form opens the server's page. */
export const DIWUZHOU_INTERNATIONAL_SITE = 'http://www.dwz56.com/';
// No Diwuzhou International number has been seen: letters and digits, with a digit, as the site's form takes them.
const NUMBER = /^(?=[A-Z]*\d)[A-Z0-9]{8,30}$/;

/** A waybill on Diwuzhou International's tracker, without spaces or hyphens. */
export function normalizeDiwuzhouInternationalNumber(raw: string): string {
  const number = typeof raw === 'string' && raw.length <= 64 ? normalizeTrackingNumber(raw) : '';
  if (!NUMBER.test(number)) throw new InvalidInputError(PROVIDER, 'Diwuzhou International waybills are 8 to 30 letters and digits');
  return number;
}

/** No Diwuzhou International row has been seen: the map is the wordings in `statuses.json`, then the shared wording rules. */
export const { stage: diwuzhouInternationalStage, statusMap: DIWUZHOU_INTERNATIONAL_MAP } = ginfoStatus(statuses.entries);

/** Diwuzhou International's tenant of the GInfo server, which answers in GB like the pages it serves. */
export const DIWUZHOU_INTERNATIONAL: GinfoTenant = {
  carrier: 'diwuzhou-international', provider: PROVIDER, api: DIWUZHOU_INTERNATIONAL_API, site: DIWUZHOU_INTERNATIONAL_SITE, normalize: normalizeDiwuzhouInternationalNumber,
  stage: diwuzhouInternationalStage, statusMap: DIWUZHOU_INTERNATIONAL_MAP, encoding: 'gb18030',
};

/** The record the tracking server gives for one number. */
export function diwuzhouInternationalLookupUrl(number: string): string {
  return ginfoLookupUrl(DIWUZHOU_INTERNATIONAL_API, number);
}

export const adapter = ginfoAdapter(DIWUZHOU_INTERNATIONAL);
