import { normalizeTrackingNumber } from '../../core/detection/index.js';
import { InvalidInputError } from '../../core/errors/index.js';
import { ginfoAdapter, ginfoLookupUrl, type GinfoTenant } from '../hgd/ginfo.js';
import { ginfoStatus } from '../hgd/ginfoStatus.js';
import statuses from './statuses.json' with { type: 'json' };

export const PROVIDER = 'Yixiang International';
/** Yixiang International's tracking server, where its site's form posts, over plain HTTP only. */
export const YIXIANG_INTERNATIONAL_API = 'http://www.szdhl.cn/cgi-bin/GInfo.dll';
/** The site whose tracking form opens the server's page. */
export const YIXIANG_INTERNATIONAL_SITE = 'http://www.szdhl.cn/';
// No Yixiang International number has been seen: letters and digits, with a digit, as the site's form takes them.
const NUMBER = /^(?=[A-Z]*\d)[A-Z0-9]{8,30}$/;

/** A waybill on Yixiang International's tracker, without spaces or hyphens. */
export function normalizeYixiangInternationalNumber(raw: string): string {
  const number = typeof raw === 'string' && raw.length <= 64 ? normalizeTrackingNumber(raw) : '';
  if (!NUMBER.test(number)) throw new InvalidInputError(PROVIDER, 'Yixiang International waybills are 8 to 30 letters and digits');
  return number;
}

/** No Yixiang International row has been seen: the map is the wordings in `statuses.json`, then the shared wording rules. */
export const { stage: yixiangInternationalStage, statusMap: YIXIANG_INTERNATIONAL_MAP } = ginfoStatus(statuses.entries);

/** Yixiang International's tenant of the GInfo server, which answers in GB like the pages it serves. */
export const YIXIANG_INTERNATIONAL: GinfoTenant = {
  carrier: 'yixiang-international', provider: PROVIDER, api: YIXIANG_INTERNATIONAL_API, site: YIXIANG_INTERNATIONAL_SITE, normalize: normalizeYixiangInternationalNumber,
  stage: yixiangInternationalStage, statusMap: YIXIANG_INTERNATIONAL_MAP, encoding: 'gb18030',
};

/** The record the tracking server gives for one number. */
export function yixiangInternationalLookupUrl(number: string): string {
  return ginfoLookupUrl(YIXIANG_INTERNATIONAL_API, number);
}

export const adapter = ginfoAdapter(YIXIANG_INTERNATIONAL);
