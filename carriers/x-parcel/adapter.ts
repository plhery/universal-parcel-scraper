import { normalizeTrackingNumber } from '../../core/detection/index.js';
import { InvalidInputError } from '../../core/errors/index.js';
import { ginfoAdapter, ginfoLookupUrl, type GinfoTenant } from '../hgd/ginfo.js';
import { ginfoStatus } from '../hgd/ginfoStatus.js';
import statuses from './statuses.json' with { type: 'json' };

export const PROVIDER = 'X-Parcel';
/** X-Parcel's tracking server, where its site's form posts, over plain HTTP only. */
export const X_PARCEL_API = 'http://www.x-parcel.com/cgi-bin/GInfo.dll';
/** The site whose tracking form opens the server's page. */
export const X_PARCEL_SITE = 'http://www.x-parcel.com/';
// No X-Parcel number has been seen: letters and digits, with a digit, as the site's form takes them.
const NUMBER = /^(?=[A-Z]*\d)[A-Z0-9]{8,30}$/;

/** A waybill on X-Parcel's tracker, without spaces or hyphens. */
export function normalizeXParcelNumber(raw: string): string {
  const number = typeof raw === 'string' && raw.length <= 64 ? normalizeTrackingNumber(raw) : '';
  if (!NUMBER.test(number)) throw new InvalidInputError(PROVIDER, 'X-Parcel waybills are 8 to 30 letters and digits');
  return number;
}

/** No X-Parcel row has been seen: the map is the wordings in `statuses.json`, then the shared wording rules. */
export const { stage: xParcelStage, statusMap: X_PARCEL_MAP } = ginfoStatus(statuses.entries);

/** X-Parcel's tenant of the GInfo server, which answers in GB like the pages it serves. */
export const X_PARCEL: GinfoTenant = {
  carrier: 'x-parcel', provider: PROVIDER, api: X_PARCEL_API, site: X_PARCEL_SITE, normalize: normalizeXParcelNumber,
  stage: xParcelStage, statusMap: X_PARCEL_MAP, encoding: 'gb18030',
};

/** The record the tracking server gives for one number. */
export function xParcelLookupUrl(number: string): string {
  return ginfoLookupUrl(X_PARCEL_API, number);
}

export const adapter = ginfoAdapter(X_PARCEL);
