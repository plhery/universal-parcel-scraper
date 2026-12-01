import { normalizeTrackingNumber } from '../../core/detection/index.js';
import { InvalidInputError } from '../../core/errors/index.js';
import { ginfoAdapter, ginfoLookupUrl, type GinfoTenant } from '../hgd/ginfo.js';
import { ginfoStatus } from '../hgd/ginfoStatus.js';
import statuses from './statuses.json' with { type: 'json' };

export const PROVIDER = 'Qiangyan International';
/** Qiangyan International's tracking server, where its site's form posts, over plain HTTP only. */
export const QIANGYAN_API = 'http://www.shqyexp.com/cgi-bin/GInfo.dll';
/** The site whose tracking form opens the server's page. */
export const QIANGYAN_SITE = 'http://www.shqyexp.com/';
// No Qiangyan International number has been seen: letters and digits, with a digit, as the site's form takes them.
const NUMBER = /^(?=[A-Z]*\d)[A-Z0-9]{8,30}$/;

/** A waybill on Qiangyan International's tracker, without spaces or hyphens. */
export function normalizeQiangyanNumber(raw: string): string {
  const number = typeof raw === 'string' && raw.length <= 64 ? normalizeTrackingNumber(raw) : '';
  if (!NUMBER.test(number)) throw new InvalidInputError(PROVIDER, 'Qiangyan International waybills are 8 to 30 letters and digits');
  return number;
}

/** No Qiangyan International row has been seen: the map is the wordings in `statuses.json`, then the shared wording rules. */
export const { stage: qiangyanStage, statusMap: QIANGYAN_MAP } = ginfoStatus(statuses.entries);

/** Qiangyan International's tenant of the GInfo server, which answers in GB like the pages it serves. */
export const QIANGYAN: GinfoTenant = {
  carrier: 'qiangyan', provider: PROVIDER, api: QIANGYAN_API, site: QIANGYAN_SITE, normalize: normalizeQiangyanNumber,
  stage: qiangyanStage, statusMap: QIANGYAN_MAP, encoding: 'gb18030',
};

/** The record the tracking server gives for one number. */
export function qiangyanLookupUrl(number: string): string {
  return ginfoLookupUrl(QIANGYAN_API, number);
}

export const adapter = ginfoAdapter(QIANGYAN);
