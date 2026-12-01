import { normalizeTrackingNumber } from '../../core/detection/index.js';
import { InvalidInputError } from '../../core/errors/index.js';
import { ginfoAdapter, ginfoLookupUrl, type GinfoTenant } from '../hgd/ginfo.js';
import { ginfoStatus } from '../hgd/ginfoStatus.js';
import statuses from './statuses.json' with { type: 'json' };

export const PROVIDER = 'Zhenhang International';
/** Zhenhang International's tracking server, where its site's form posts, over plain HTTP only. */
export const ZHENHANG_API = 'http://www.hzzhexp.com/cgi-bin/GInfo.dll';
/** The site whose tracking form opens the server's page. */
export const ZHENHANG_SITE = 'http://www.hzzhexp.com/';
// No Zhenhang International number has been seen: letters and digits, with a digit, as the site's form takes them.
const NUMBER = /^(?=[A-Z]*\d)[A-Z0-9]{8,30}$/;

/** A waybill on Zhenhang International's tracker, without spaces or hyphens. */
export function normalizeZhenhangNumber(raw: string): string {
  const number = typeof raw === 'string' && raw.length <= 64 ? normalizeTrackingNumber(raw) : '';
  if (!NUMBER.test(number)) throw new InvalidInputError(PROVIDER, 'Zhenhang International waybills are 8 to 30 letters and digits');
  return number;
}

/** No Zhenhang International row has been seen: the map is the wordings in `statuses.json`, then the shared wording rules. */
export const { stage: zhenhangStage, statusMap: ZHENHANG_MAP } = ginfoStatus(statuses.entries);

/** Zhenhang International's tenant of the GInfo server, which answers in GB like the pages it serves. */
export const ZHENHANG: GinfoTenant = {
  carrier: 'zhenhang', provider: PROVIDER, api: ZHENHANG_API, site: ZHENHANG_SITE, normalize: normalizeZhenhangNumber,
  stage: zhenhangStage, statusMap: ZHENHANG_MAP, encoding: 'gb18030',
};

/** The record the tracking server gives for one number. */
export function zhenhangLookupUrl(number: string): string {
  return ginfoLookupUrl(ZHENHANG_API, number);
}

export const adapter = ginfoAdapter(ZHENHANG);
