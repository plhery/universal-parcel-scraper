import { normalizeTrackingNumber } from '../../core/detection/index.js';
import { InvalidInputError } from '../../core/errors/index.js';
import { ginfoAdapter, ginfoLookupUrl, type GinfoTenant } from '../hgd/ginfo.js';
import { ginfoStatus } from '../hgd/ginfoStatus.js';
import statuses from './statuses.json' with { type: 'json' };

export const PROVIDER = 'Juding International';
/** Juding International's tracking server, where its site's form posts, over plain HTTP only. */
export const JUDING_INTERNATIONAL_API = 'http://www.jd-168.com/cgi-bin/GInfo.dll';
/** The site whose tracking form opens the server's page. */
export const JUDING_INTERNATIONAL_SITE = 'http://www.jd-168.com/';
// Letters and digits, with a digit, as the site's form takes them: its one public waybill is D and nineteen digits.
const NUMBER = /^(?=[A-Z]*\d)[A-Z0-9]{8,30}$/;

/** A waybill on Juding International's tracker, without spaces or hyphens. */
export function normalizeJudingInternationalNumber(raw: string): string {
  const number = typeof raw === 'string' && raw.length <= 64 ? normalizeTrackingNumber(raw) : '';
  if (!NUMBER.test(number)) throw new InvalidInputError(PROVIDER, 'Juding International waybills are 8 to 30 letters and digits');
  return number;
}

/** The map is the wordings in `statuses.json`, then the shared wording rules. */
export const { stage: judingInternationalStage, statusMap: JUDING_INTERNATIONAL_MAP } = ginfoStatus(statuses.entries);

/**
 * Juding International's tenant of the GInfo server, which answers in UTF-8 although its pages are GB. Its page shows
 * `STATE` 3 as delivered (送达！) with `ADATE` as the delivery time.
 */
export const JUDING_INTERNATIONAL: GinfoTenant = {
  carrier: 'juding-international', provider: PROVIDER, api: JUDING_INTERNATIONAL_API, site: JUDING_INTERNATIONAL_SITE, normalize: normalizeJudingInternationalNumber,
  stage: judingInternationalStage, statusMap: JUDING_INTERNATIONAL_MAP, deliveredState: true,
};

/** The record the tracking server gives for one number. */
export function judingInternationalLookupUrl(number: string): string {
  return ginfoLookupUrl(JUDING_INTERNATIONAL_API, number);
}

export const adapter = ginfoAdapter(JUDING_INTERNATIONAL);
