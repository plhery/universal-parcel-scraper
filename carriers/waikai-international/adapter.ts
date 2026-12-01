import { normalizeTrackingNumber } from '../../core/detection/index.js';
import { InvalidInputError } from '../../core/errors/index.js';
import { ginfoAdapter, ginfoLookupUrl, type GinfoTenant } from '../hgd/ginfo.js';
import { ginfoStatus } from '../hgd/ginfoStatus.js';
import statuses from './statuses.json' with { type: 'json' };

export const PROVIDER = 'Waikai International';
/** Waikai International's tracking server, where its site's form posts, over plain HTTP only. */
export const WAIKAI_INTERNATIONAL_API = 'http://www.shwaikai88.com/cgi-bin/GInfo.dll';
/** The site whose tracking form opens the server's page. */
export const WAIKAI_INTERNATIONAL_SITE = 'http://www.shwaikai88.com/';
// No Waikai International number has been seen: letters and digits, with a digit, as the site's form takes them.
const NUMBER = /^(?=[A-Z]*\d)[A-Z0-9]{8,30}$/;

/** A waybill on Waikai International's tracker, without spaces or hyphens. */
export function normalizeWaikaiInternationalNumber(raw: string): string {
  const number = typeof raw === 'string' && raw.length <= 64 ? normalizeTrackingNumber(raw) : '';
  if (!NUMBER.test(number)) throw new InvalidInputError(PROVIDER, 'Waikai International waybills are 8 to 30 letters and digits');
  return number;
}

/** No Waikai International row has been seen: the map is the wordings in `statuses.json`, then the shared wording rules. */
export const { stage: waikaiInternationalStage, statusMap: WAIKAI_INTERNATIONAL_MAP } = ginfoStatus(statuses.entries);

/** Waikai International's tenant of the GInfo server, which answers in GB like the pages it serves. */
export const WAIKAI_INTERNATIONAL: GinfoTenant = {
  carrier: 'waikai-international', provider: PROVIDER, api: WAIKAI_INTERNATIONAL_API, site: WAIKAI_INTERNATIONAL_SITE, normalize: normalizeWaikaiInternationalNumber,
  stage: waikaiInternationalStage, statusMap: WAIKAI_INTERNATIONAL_MAP, encoding: 'gb18030',
};

/** The record the tracking server gives for one number. */
export function waikaiInternationalLookupUrl(number: string): string {
  return ginfoLookupUrl(WAIKAI_INTERNATIONAL_API, number);
}

export const adapter = ginfoAdapter(WAIKAI_INTERNATIONAL);
