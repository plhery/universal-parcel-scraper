import { normalizeTrackingNumber } from '../../core/detection/index.js';
import { InvalidInputError } from '../../core/errors/index.js';
import { ginfoAdapter, ginfoLookupUrl, type GinfoTenant } from '../hgd/ginfo.js';
import { ginfoStatus } from '../hgd/ginfoStatus.js';
import statuses from './statuses.json' with { type: 'json' };

export const PROVIDER = 'Jiedan Logistics';
/** Jiedan Logistics's tracking server, where its site's form posts, over plain HTTP only. */
export const JIEDAN_LOGISTICS_API = 'http://www.jdexp.cn/cgi-bin/GInfo.dll';
/** The site whose tracking form opens the server's page. */
export const JIEDAN_LOGISTICS_SITE = 'http://www.jdexp.cn/';
// No Jiedan Logistics number has been seen: letters and digits, with a digit, as the site's form takes them.
const NUMBER = /^(?=[A-Z]*\d)[A-Z0-9]{8,30}$/;

/** A waybill on Jiedan Logistics's tracker, without spaces or hyphens. */
export function normalizeJiedanLogisticsNumber(raw: string): string {
  const number = typeof raw === 'string' && raw.length <= 64 ? normalizeTrackingNumber(raw) : '';
  if (!NUMBER.test(number)) throw new InvalidInputError(PROVIDER, 'Jiedan Logistics waybills are 8 to 30 letters and digits');
  return number;
}

/** No Jiedan Logistics row has been seen: the map is the wordings in `statuses.json`, then the shared wording rules. */
export const { stage: jiedanLogisticsStage, statusMap: JIEDAN_LOGISTICS_MAP } = ginfoStatus(statuses.entries);

/** Jiedan Logistics's tenant of the GInfo server, which answers in GB like the pages it serves. */
export const JIEDAN_LOGISTICS: GinfoTenant = {
  carrier: 'jiedan-logistics', provider: PROVIDER, api: JIEDAN_LOGISTICS_API, site: JIEDAN_LOGISTICS_SITE, normalize: normalizeJiedanLogisticsNumber,
  stage: jiedanLogisticsStage, statusMap: JIEDAN_LOGISTICS_MAP, encoding: 'gb18030',
};

/** The record the tracking server gives for one number. */
export function jiedanLogisticsLookupUrl(number: string): string {
  return ginfoLookupUrl(JIEDAN_LOGISTICS_API, number);
}

export const adapter = ginfoAdapter(JIEDAN_LOGISTICS);
