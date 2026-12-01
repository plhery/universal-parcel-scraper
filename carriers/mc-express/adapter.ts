import { normalizeTrackingNumber } from '../../core/detection/index.js';
import { InvalidInputError } from '../../core/errors/index.js';
import { ginfoAdapter, ginfoLookupUrl, type GinfoTenant } from '../hgd/ginfo.js';
import { ginfoStatus } from '../hgd/ginfoStatus.js';
import statuses from './statuses.json' with { type: 'json' };

export const PROVIDER = 'MC Express';
/** MC Express's tracking server, where its site's form posts, over plain HTTP only. */
export const MC_EXPRESS_API = 'http://www.mcchina-express.com/cgi-bin/GInfo.dll';
/** The site whose tracking form opens the server's page. */
export const MC_EXPRESS_SITE = 'http://www.mcchina-express.com/';
// No MC Express number has been seen: letters and digits, with a digit, as the site's form takes them.
const NUMBER = /^(?=[A-Z]*\d)[A-Z0-9]{8,30}$/;

/** A waybill on MC Express's tracker, without spaces or hyphens. */
export function normalizeMcExpressNumber(raw: string): string {
  const number = typeof raw === 'string' && raw.length <= 64 ? normalizeTrackingNumber(raw) : '';
  if (!NUMBER.test(number)) throw new InvalidInputError(PROVIDER, 'MC Express waybills are 8 to 30 letters and digits');
  return number;
}

/** No MC Express row has been seen: the map is the wordings in `statuses.json`, then the shared wording rules. */
export const { stage: mcExpressStage, statusMap: MC_EXPRESS_MAP } = ginfoStatus(statuses.entries);

/** MC Express's tenant of the GInfo server, which answers in GB like the pages it serves. */
export const MC_EXPRESS: GinfoTenant = {
  carrier: 'mc-express', provider: PROVIDER, api: MC_EXPRESS_API, site: MC_EXPRESS_SITE, normalize: normalizeMcExpressNumber,
  stage: mcExpressStage, statusMap: MC_EXPRESS_MAP, encoding: 'gb18030',
};

/** The record the tracking server gives for one number. */
export function mcExpressLookupUrl(number: string): string {
  return ginfoLookupUrl(MC_EXPRESS_API, number);
}

export const adapter = ginfoAdapter(MC_EXPRESS);
