import { normalizeTrackingNumber } from '../../core/detection/index.js';
import { InvalidInputError } from '../../core/errors/index.js';
import { ginfoAdapter, ginfoLookupUrl, type GinfoTenant } from '../hgd/ginfo.js';
import { ginfoStatus } from '../hgd/ginfoStatus.js';
import statuses from './statuses.json' with { type: 'json' };

export const PROVIDER = 'Hongyang International';
/** Hongyang International's tracking server, where its site's form posts, over plain HTTP only. */
export const HONGYANG_INTERNATIONAL_API = 'http://www.hy-exp.com/cgi-bin/GInfo.dll';
/** The site whose tracking form opens the server's page. */
export const HONGYANG_INTERNATIONAL_SITE = 'http://www.hy-exp.com/';
// No Hongyang International number has been seen: letters and digits, with a digit, as the site's form takes them.
const NUMBER = /^(?=[A-Z]*\d)[A-Z0-9]{8,30}$/;

/** A waybill on Hongyang International's tracker, without spaces or hyphens. */
export function normalizeHongyangInternationalNumber(raw: string): string {
  const number = typeof raw === 'string' && raw.length <= 64 ? normalizeTrackingNumber(raw) : '';
  if (!NUMBER.test(number)) throw new InvalidInputError(PROVIDER, 'Hongyang International waybills are 8 to 30 letters and digits');
  return number;
}

/** No Hongyang International row has been seen: the map is the wordings in `statuses.json`, then the shared wording rules. */
export const { stage: hongyangInternationalStage, statusMap: HONGYANG_INTERNATIONAL_MAP } = ginfoStatus(statuses.entries);

/** Hongyang International's tenant of the GInfo server, which answers in GB like the pages it serves. */
export const HONGYANG_INTERNATIONAL: GinfoTenant = {
  carrier: 'hongyang-international', provider: PROVIDER, api: HONGYANG_INTERNATIONAL_API, site: HONGYANG_INTERNATIONAL_SITE, normalize: normalizeHongyangInternationalNumber,
  stage: hongyangInternationalStage, statusMap: HONGYANG_INTERNATIONAL_MAP, encoding: 'gb18030',
};

/** The record the tracking server gives for one number. */
export function hongyangInternationalLookupUrl(number: string): string {
  return ginfoLookupUrl(HONGYANG_INTERNATIONAL_API, number);
}

export const adapter = ginfoAdapter(HONGYANG_INTERNATIONAL);
