import { normalizeTrackingNumber } from '../../core/detection/index.js';
import { InvalidInputError } from '../../core/errors/index.js';
import { ginfoAdapter, ginfoLookupUrl, type GinfoRowZone, type GinfoTenant } from '../hgd/ginfo.js';
import { ginfoStatus } from '../hgd/ginfoStatus.js';
import statuses from './statuses.json' with { type: 'json' };

export const PROVIDER = 'CkeEx';
/** CkeEx's tracking server, which its tracking page asks. */
export const CKEEX_API = 'https://www.ckeex.com/cgi-bin/GInfo.dll';
/** The tracking page, sent as the referring page. */
export const CKEEX_SITE = 'https://www.ckeex.com/track.html';
// No CkeEx number has been seen: letters and digits, with a digit, as the page's box takes them.
const NUMBER = /^(?=[A-Z]*\d)[A-Z0-9]{7,30}$/;
// The place its Dubai station writes, which the page compares without case or a closing full stop.
const DUBAI = /^DUBAI UAE\.?$/i;

/** A waybill on CkeEx's tracker, without spaces or hyphens. */
export function normalizeCkeexNumber(raw: string): string {
  const number = typeof raw === 'string' && raw.length <= 64 ? normalizeTrackingNumber(raw) : '';
  if (!NUMBER.test(number)) throw new InvalidInputError(PROVIDER, 'CkeEx waybills are 7 to 30 letters and digits');
  return number;
}

/** No CkeEx row has been seen: the map is the wordings in `statuses.json`, then the shared wording rules. */
export const { stage: ckeexStage, statusMap: CKEEX_MAP } = ginfoStatus(statuses.entries);

/**
 * The tracking page moves the rows written at Dubai back four hours to show them on Dubai's clock,
 * so those rows are written on China's, the forwarder's own. Other rows keep their wall clocks.
 */
export function ckeexZone(place: string): GinfoRowZone | null {
  return DUBAI.test(place.trim()) ? { zone: 'Asia/Shanghai', basis: 'carrier' } : null;
}

/** CkeEx's tenant of the GInfo server, which answers in GB like the pages it serves. */
export const CKEEX: GinfoTenant = {
  carrier: 'ckeex', provider: PROVIDER, api: CKEEX_API, site: CKEEX_SITE, normalize: normalizeCkeexNumber,
  stage: ckeexStage, statusMap: CKEEX_MAP, zone: ckeexZone, encoding: 'gb18030',
};

/** The record the tracking server gives for one number. */
export function ckeexLookupUrl(number: string): string {
  return ginfoLookupUrl(CKEEX_API, number);
}

export const adapter = ginfoAdapter(CKEEX);
