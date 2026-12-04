import { normalizeTrackingNumber } from '../../core/detection/index.js';
import { InvalidInputError } from '../../core/errors/index.js';
import { ginfoAdapter, ginfoLookupUrl, type GinfoTenant } from '../hgd/ginfo.js';
import { ginfoStatus } from '../hgd/ginfoStatus.js';
import statuses from './statuses.json' with { type: 'json' };

export const PROVIDER = 'AAIEX';
/** AAIEX's tracking server, which its site's tracking page asks. */
export const AAIEX_API = 'https://www.aaiex.com/cgi-bin/GInfo.dll';
/** The tracking page, sent as the referring page. */
export const AAIEX_SITE = 'https://www.aaiex.com/tracking';
// No AAIEX number has been seen: letters and digits, with a digit, as the page's box takes them.
const NUMBER = /^(?=[A-Z]*\d)[A-Z0-9]{7,30}$/;

/** A waybill on AAIEX's tracker, without spaces or hyphens. */
export function normalizeAaiexNumber(raw: string): string {
  const number = typeof raw === 'string' && raw.length <= 64 ? normalizeTrackingNumber(raw) : '';
  if (!NUMBER.test(number)) throw new InvalidInputError(PROVIDER, 'AAIEX waybills are 7 to 30 letters and digits');
  return number;
}

/** No AAIEX row has been seen: the map is the wordings in `statuses.json`, then the shared wording rules. */
export const { stage: aaiexStage, statusMap: AAIEX_MAP } = ginfoStatus(statuses.entries);

/** AAIEX's tenant of the GInfo server, which answers in GB like the pages it serves. */
export const AAIEX: GinfoTenant = {
  carrier: 'aaiex', provider: PROVIDER, api: AAIEX_API, site: AAIEX_SITE, normalize: normalizeAaiexNumber,
  stage: aaiexStage, statusMap: AAIEX_MAP, encoding: 'gb18030',
};

/** The record the tracking server gives for one number. */
export function aaiexLookupUrl(number: string): string {
  return ginfoLookupUrl(AAIEX_API, number);
}

export const adapter = ginfoAdapter(AAIEX);
