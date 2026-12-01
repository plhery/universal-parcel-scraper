import { normalizeTrackingNumber } from '../../core/detection/index.js';
import { InvalidInputError } from '../../core/errors/index.js';
import { ginfoAdapter, ginfoLookupUrl, type GinfoTenant } from '../hgd/ginfo.js';
import { ginfoStatus } from '../hgd/ginfoStatus.js';
import statuses from './statuses.json' with { type: 'json' };

export const PROVIDER = 'Chuanhe International';
/** Chuanhe International's tracking server, where its site's form posts, over plain HTTP only. */
export const CHUANHE_INTERNATIONAL_API = 'http://www.hzchgj.com/cgi-bin/GInfo.dll';
/** The site whose tracking form opens the server's page. */
export const CHUANHE_INTERNATIONAL_SITE = 'http://www.hzchgj.com/';
// No Chuanhe International number has been seen: letters and digits, with a digit, as the site's form takes them.
const NUMBER = /^(?=[A-Z]*\d)[A-Z0-9]{8,30}$/;

/** A waybill on Chuanhe International's tracker, without spaces or hyphens. */
export function normalizeChuanheInternationalNumber(raw: string): string {
  const number = typeof raw === 'string' && raw.length <= 64 ? normalizeTrackingNumber(raw) : '';
  if (!NUMBER.test(number)) throw new InvalidInputError(PROVIDER, 'Chuanhe International waybills are 8 to 30 letters and digits');
  return number;
}

/** No Chuanhe International row has been seen: the map is the wordings in `statuses.json`, then the shared wording rules. */
export const { stage: chuanheInternationalStage, statusMap: CHUANHE_INTERNATIONAL_MAP } = ginfoStatus(statuses.entries);

/** Chuanhe International's tenant of the GInfo server, which answers in GB like the pages it serves. */
export const CHUANHE_INTERNATIONAL: GinfoTenant = {
  carrier: 'chuanhe-international', provider: PROVIDER, api: CHUANHE_INTERNATIONAL_API, site: CHUANHE_INTERNATIONAL_SITE, normalize: normalizeChuanheInternationalNumber,
  stage: chuanheInternationalStage, statusMap: CHUANHE_INTERNATIONAL_MAP, encoding: 'gb18030',
};

/** The record the tracking server gives for one number. */
export function chuanheInternationalLookupUrl(number: string): string {
  return ginfoLookupUrl(CHUANHE_INTERNATIONAL_API, number);
}

export const adapter = ginfoAdapter(CHUANHE_INTERNATIONAL);
