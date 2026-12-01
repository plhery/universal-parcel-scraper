import { normalizeTrackingNumber } from '../../core/detection/index.js';
import { InvalidInputError } from '../../core/errors/index.js';
import { ginfoAdapter, ginfoLookupUrl, type GinfoTenant } from '../hgd/ginfo.js';
import { ginfoStatus } from '../hgd/ginfoStatus.js';
import statuses from './statuses.json' with { type: 'json' };

export const PROVIDER = 'Shanghai Quanna';
/** Shanghai Quanna's tracking server, where its site's form posts, over plain HTTP only. */
export const QUANNA_API = 'http://www.shqnex.com/cgi-bin/GInfo.dll';
/** The site whose tracking form opens the server's page. */
export const QUANNA_SITE = 'http://www.shqnex.com/';
// No Shanghai Quanna number has been seen: letters and digits, with a digit, as the site's form takes them.
const NUMBER = /^(?=[A-Z]*\d)[A-Z0-9]{7,30}$/;

/** A waybill on Shanghai Quanna's tracker, without spaces or hyphens. */
export function normalizeQuannaNumber(raw: string): string {
  const number = typeof raw === 'string' && raw.length <= 64 ? normalizeTrackingNumber(raw) : '';
  if (!NUMBER.test(number)) throw new InvalidInputError(PROVIDER, 'Shanghai Quanna waybills are 7 to 30 letters and digits');
  return number;
}

/** No Shanghai Quanna row has been seen: the map is the wordings in `statuses.json`, then the shared wording rules. */
export const { stage: quannaStage, statusMap: QUANNA_MAP } = ginfoStatus(statuses.entries);

/** Shanghai Quanna's tenant of the GInfo server, which answers in GB like the pages it serves. */
export const QUANNA: GinfoTenant = {
  carrier: 'shanghai-quanna', provider: PROVIDER, api: QUANNA_API, site: QUANNA_SITE, normalize: normalizeQuannaNumber,
  stage: quannaStage, statusMap: QUANNA_MAP, encoding: 'gb18030',
};

/** The record the tracking server gives for one number. */
export function quannaLookupUrl(number: string): string {
  return ginfoLookupUrl(QUANNA_API, number);
}

export const adapter = ginfoAdapter(QUANNA);
