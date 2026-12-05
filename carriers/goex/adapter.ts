import { normalizeTrackingNumber } from '../../core/detection/index.js';
import { InvalidInputError } from '../../core/errors/index.js';
import { ginfoAdapter, ginfoLookupUrl, type GinfoTenant } from '../hgd/ginfo.js';
import { ginfoStatus } from '../hgd/ginfoStatus.js';
import statuses from './statuses.json' with { type: 'json' };

export const PROVIDER = 'Shianda Express';
/** Shianda Express's tracking server, which its site's tracking page asks. */
export const GOEX_API = 'https://www.goex.co.nz/cgi-bin/GInfo.dll';
/** The tracking page, sent as the referring page. */
export const GOEX_SITE = 'https://www.goex.co.nz/track/';
// No Shianda Express number has been seen: letters and digits, with a digit, as the page's box takes them.
const NUMBER = /^(?=[A-Z]*\d)[A-Z0-9]{7,30}$/;

/** A waybill on Shianda Express's tracker, without spaces or hyphens. */
export function normalizeGoexNumber(raw: string): string {
  const number = typeof raw === 'string' && raw.length <= 64 ? normalizeTrackingNumber(raw) : '';
  if (!NUMBER.test(number)) throw new InvalidInputError(PROVIDER, 'Shianda Express waybills are 7 to 30 letters and digits');
  return number;
}

/** No Shianda Express row has been seen: the map is the wordings in `statuses.json`, then the shared wording rules. */
export const { stage: goexStage, statusMap: GOEX_MAP } = ginfoStatus(statuses.entries);

/** Shianda Express's tenant of the GInfo server, which answers in GB like the pages it serves. */
export const GOEX: GinfoTenant = {
  carrier: 'goex', provider: PROVIDER, api: GOEX_API, site: GOEX_SITE, normalize: normalizeGoexNumber,
  stage: goexStage, statusMap: GOEX_MAP, encoding: 'gb18030',
};

/** The record the tracking server gives for one number. */
export function goexLookupUrl(number: string): string {
  return ginfoLookupUrl(GOEX_API, number);
}

export const adapter = ginfoAdapter(GOEX);
