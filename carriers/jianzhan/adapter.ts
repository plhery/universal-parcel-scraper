import { normalizeTrackingNumber } from '../../core/detection/index.js';
import { InvalidInputError } from '../../core/errors/index.js';
import { ginfoAdapter, ginfoLookupUrl, type GinfoTenant } from '../hgd/ginfo.js';
import { ginfoStatus } from '../hgd/ginfoStatus.js';
import statuses from './statuses.json' with { type: 'json' };

export const PROVIDER = 'Jianzhan Logistics';
/** Jianzhan Logistics's tracking server, where its site's form posts, over plain HTTP only. */
export const JIANZHAN_API = 'http://www.jzexp.com.cn/cgi-bin/GInfo.dll';
/** The site whose tracking form opens the server's page. */
export const JIANZHAN_SITE = 'http://www.jzexp.com.cn/';
// No Jianzhan Logistics number has been seen: letters and digits, with a digit, as the site's form takes them.
const NUMBER = /^(?=[A-Z]*\d)[A-Z0-9]{8,30}$/;

/** A waybill on Jianzhan Logistics's tracker, without spaces or hyphens. */
export function normalizeJianzhanNumber(raw: string): string {
  const number = typeof raw === 'string' && raw.length <= 64 ? normalizeTrackingNumber(raw) : '';
  if (!NUMBER.test(number)) throw new InvalidInputError(PROVIDER, 'Jianzhan Logistics waybills are 8 to 30 letters and digits');
  return number;
}

/** No Jianzhan Logistics row has been seen: the map is the wordings in `statuses.json`, then the shared wording rules. */
export const { stage: jianzhanStage, statusMap: JIANZHAN_MAP } = ginfoStatus(statuses.entries);

/** Jianzhan Logistics's tenant of the GInfo server, which answers in GB like the pages it serves. */
export const JIANZHAN: GinfoTenant = {
  carrier: 'jianzhan', provider: PROVIDER, api: JIANZHAN_API, site: JIANZHAN_SITE, normalize: normalizeJianzhanNumber,
  stage: jianzhanStage, statusMap: JIANZHAN_MAP, encoding: 'gb18030',
};

/** The record the tracking server gives for one number. */
export function jianzhanLookupUrl(number: string): string {
  return ginfoLookupUrl(JIANZHAN_API, number);
}

export const adapter = ginfoAdapter(JIANZHAN);
