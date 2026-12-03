import { normalizeTrackingNumber } from '../../core/detection/index.js';
import { InvalidInputError } from '../../core/errors/index.js';
import { ginfoAdapter, ginfoLookupUrl, type GinfoTenant } from '../hgd/ginfo.js';
import { ginfoStatus } from '../hgd/ginfoStatus.js';
import statuses from './statuses.json' with { type: 'json' };

export const PROVIDER = 'HKD Express';
/** HKD Express's tracking server, which its site's tracking page asks, over HTTPS. */
export const HKD_EXPRESS_API = 'https://www.hkdexpress.net/tracking-api/GInfo.dll';
/** The site whose tracking form opens the server's page. */
export const HKD_EXPRESS_SITE = 'https://www.hkdexpress.net/track';
// No HKD Express number has been seen: letters and digits, with a digit, as the site's form takes them.
const NUMBER = /^(?=[A-Z]*\d)[A-Z0-9]{8,30}$/;

/** A waybill on HKD Express's tracker, without spaces or hyphens. */
export function normalizeHkdExpressNumber(raw: string): string {
  const number = typeof raw === 'string' && raw.length <= 64 ? normalizeTrackingNumber(raw) : '';
  if (!NUMBER.test(number)) throw new InvalidInputError(PROVIDER, 'HKD Express waybills are 8 to 30 letters and digits');
  return number;
}

/** No HKD Express row has been seen: the map is the wordings in `statuses.json`, then the shared wording rules. */
export const { stage: hkdExpressStage, statusMap: HKD_EXPRESS_MAP } = ginfoStatus(statuses.entries);

/** HKD Express's tenant of the GInfo server, which answers in GB like the pages it serves. */
export const HKD_EXPRESS: GinfoTenant = {
  carrier: 'hkd-express', provider: PROVIDER, api: HKD_EXPRESS_API, site: HKD_EXPRESS_SITE, normalize: normalizeHkdExpressNumber,
  stage: hkdExpressStage, statusMap: HKD_EXPRESS_MAP, encoding: 'gb18030',
};

/** The record the tracking server gives for one number. */
export function hkdExpressLookupUrl(number: string): string {
  return ginfoLookupUrl(HKD_EXPRESS_API, number);
}

export const adapter = ginfoAdapter(HKD_EXPRESS);
