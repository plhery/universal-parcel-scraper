import { normalizeTrackingNumber } from '../../core/detection/index.js';
import { InvalidInputError } from '../../core/errors/index.js';
import { ginfoAdapter, ginfoLookupUrl, type GinfoTenant } from '../hgd/ginfo.js';
import { ginfoStatus } from '../hgd/ginfoStatus.js';
import statuses from './statuses.json' with { type: 'json' };

export const PROVIDER = 'LF Express';
/** LF Express's tracking server, where its site's form posts. */
export const LF_EXPRESS_API = 'https://www.lf-express.com/cgi-bin/GInfo.dll';
/** The site whose tracking form opens the server's page. */
export const LF_EXPRESS_SITE = 'https://www.lf-express.com/';
// Its one public number is LF and nine digits; any letters and digits, with a digit, as the site's form takes them.
const NUMBER = /^(?=[A-Z]*\d)[A-Z0-9]{7,30}$/;

/** A waybill on LF Express's tracker, without spaces or hyphens. */
export function normalizeLfExpressNumber(raw: string): string {
  const number = typeof raw === 'string' && raw.length <= 64 ? normalizeTrackingNumber(raw) : '';
  if (!NUMBER.test(number)) throw new InvalidInputError(PROVIDER, 'LF Express waybills are 7 to 30 letters and digits');
  return number;
}

/** The wordings in `statuses.json`, as its public sample's rows give them, then the shared wording rules. */
export const { stage: lfExpressStage, statusMap: LF_EXPRESS_MAP } = ginfoStatus(statuses.entries);

/**
 * LF Express's tenant of the GInfo server. Its record comes back in UTF-8 although its pages are GB, which
 * a reply that is not UTF-8 is read as. Its page shows `STATE` 3 as delivered (送达！) with `ADATE` as the
 * delivery time, while the last row is the handover to YTO.
 */
export const LF_EXPRESS: GinfoTenant = {
  carrier: 'lf-express', provider: PROVIDER, api: LF_EXPRESS_API, site: LF_EXPRESS_SITE, normalize: normalizeLfExpressNumber,
  stage: lfExpressStage, statusMap: LF_EXPRESS_MAP, deliveredState: true, encoding: 'gb18030', http1: true,
};

/** The record the tracking server gives for one number. */
export function lfExpressLookupUrl(number: string): string {
  return ginfoLookupUrl(LF_EXPRESS_API, number);
}

export const adapter = ginfoAdapter(LF_EXPRESS);
