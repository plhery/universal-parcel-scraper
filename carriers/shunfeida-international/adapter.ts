import { normalizeTrackingNumber } from '../../core/detection/index.js';
import { InvalidInputError } from '../../core/errors/index.js';
import { ginfoAdapter, ginfoLookupUrl, type GinfoTenant } from '../hgd/ginfo.js';
import { ginfoStatus } from '../hgd/ginfoStatus.js';
import statuses from './statuses.json' with { type: 'json' };

export const PROVIDER = 'Shunfeida International';
/** Shunfeida International's tracking server, where its site's form posts, over plain HTTP only. */
export const SHUNFEIDA_INTERNATIONAL_API = 'http://sfdkd.ebaidi.com/cgi-bin/GInfo.dll';
/** The site whose tracking form opens the server's page. */
export const SHUNFEIDA_INTERNATIONAL_SITE = 'http://www.sfdkd.com/';
// No Shunfeida International number has been seen: letters and digits, with a digit, as the site's form takes them.
const NUMBER = /^(?=[A-Z]*\d)[A-Z0-9]{8,30}$/;

/** A waybill on Shunfeida International's tracker, without spaces or hyphens. */
export function normalizeShunfeidaInternationalNumber(raw: string): string {
  const number = typeof raw === 'string' && raw.length <= 64 ? normalizeTrackingNumber(raw) : '';
  if (!NUMBER.test(number)) throw new InvalidInputError(PROVIDER, 'Shunfeida International waybills are 8 to 30 letters and digits');
  return number;
}

/** No Shunfeida International row has been seen: the map is the wordings in `statuses.json`, then the shared wording rules. */
export const { stage: shunfeidaInternationalStage, statusMap: SHUNFEIDA_INTERNATIONAL_MAP } = ginfoStatus(statuses.entries);

/** Shunfeida International's tenant of the GInfo server, which answers in GB like the pages it serves. */
export const SHUNFEIDA_INTERNATIONAL: GinfoTenant = {
  carrier: 'shunfeida-international', provider: PROVIDER, api: SHUNFEIDA_INTERNATIONAL_API, site: SHUNFEIDA_INTERNATIONAL_SITE, normalize: normalizeShunfeidaInternationalNumber,
  stage: shunfeidaInternationalStage, statusMap: SHUNFEIDA_INTERNATIONAL_MAP, encoding: 'gb18030',
};

/** The record the tracking server gives for one number. */
export function shunfeidaInternationalLookupUrl(number: string): string {
  return ginfoLookupUrl(SHUNFEIDA_INTERNATIONAL_API, number);
}

export const adapter = ginfoAdapter(SHUNFEIDA_INTERNATIONAL);
