import { normalizeTrackingNumber } from '../../core/detection/index.js';
import { InvalidInputError } from '../../core/errors/index.js';
import { ginfoAdapter, ginfoLookupUrl, type GinfoTenant } from '../hgd/ginfo.js';
import { ginfoStatus } from '../hgd/ginfoStatus.js';
import statuses from './statuses.json' with { type: 'json' };

export const PROVIDER = 'Bainian Yuntong';
/** Bainian Yuntong's tracking server, where its site's form posts, over plain HTTP only. */
export const BAINIAN_YUNTONG_API = 'http://www.bnyto.com/cgi-bin/GInfo.dll';
/** The site whose tracking form opens the server's page. */
export const BAINIAN_YUNTONG_SITE = 'http://www.bnyto.com/';
// No Bainian Yuntong number has been seen: letters and digits, with a digit, as the site's form takes them.
const NUMBER = /^(?=[A-Z]*\d)[A-Z0-9]{8,30}$/;

/** A waybill on Bainian Yuntong's tracker, without spaces or hyphens. */
export function normalizeBainianYuntongNumber(raw: string): string {
  const number = typeof raw === 'string' && raw.length <= 64 ? normalizeTrackingNumber(raw) : '';
  if (!NUMBER.test(number)) throw new InvalidInputError(PROVIDER, 'Bainian Yuntong waybills are 8 to 30 letters and digits');
  return number;
}

/** No Bainian Yuntong row has been seen: the map is the wordings in `statuses.json`, then the shared wording rules. */
export const { stage: bainianYuntongStage, statusMap: BAINIAN_YUNTONG_MAP } = ginfoStatus(statuses.entries);

/** Bainian Yuntong's tenant of the GInfo server, which answers in GB like the pages it serves. */
export const BAINIAN_YUNTONG: GinfoTenant = {
  carrier: 'bainian-yuntong', provider: PROVIDER, api: BAINIAN_YUNTONG_API, site: BAINIAN_YUNTONG_SITE, normalize: normalizeBainianYuntongNumber,
  stage: bainianYuntongStage, statusMap: BAINIAN_YUNTONG_MAP, encoding: 'gb18030',
};

/** The record the tracking server gives for one number. */
export function bainianYuntongLookupUrl(number: string): string {
  return ginfoLookupUrl(BAINIAN_YUNTONG_API, number);
}

export const adapter = ginfoAdapter(BAINIAN_YUNTONG);
