import { normalizeTrackingNumber } from '../../core/detection/index.js';
import { InvalidInputError } from '../../core/errors/index.js';
import { ginfoAdapter, ginfoLookupUrl, type GinfoTenant } from '../hgd/ginfo.js';
import { ginfoStatus } from '../hgd/ginfoStatus.js';
import statuses from './statuses.json' with { type: 'json' };

export const PROVIDER = 'Lingke Like International';
/** Lingke Like International's tracking server, where its site's form posts, over plain HTTP only. */
export const LINGKE_LIKE_API = 'http://www.lk-exp.com/cgi-bin/GInfo.dll';
/** The site whose tracking form opens the server's page. */
export const LINGKE_LIKE_SITE = 'http://www.lk-exp.com/';
// No Lingke Like International number has been seen: letters and digits, with a digit, as the site's form takes them.
const NUMBER = /^(?=[A-Z]*\d)[A-Z0-9]{8,30}$/;

/** A waybill on Lingke Like International's tracker, without spaces or hyphens. */
export function normalizeLingkeLikeNumber(raw: string): string {
  const number = typeof raw === 'string' && raw.length <= 64 ? normalizeTrackingNumber(raw) : '';
  if (!NUMBER.test(number)) throw new InvalidInputError(PROVIDER, 'Lingke Like International waybills are 8 to 30 letters and digits');
  return number;
}

/** No Lingke Like International row has been seen: the map is the wordings in `statuses.json`, then the shared wording rules. */
export const { stage: lingkeLikeStage, statusMap: LINGKE_LIKE_MAP } = ginfoStatus(statuses.entries);

/** Lingke Like International's tenant of the GInfo server, which answers in GB like the pages it serves. */
export const LINGKE_LIKE: GinfoTenant = {
  carrier: 'lingke-like', provider: PROVIDER, api: LINGKE_LIKE_API, site: LINGKE_LIKE_SITE, normalize: normalizeLingkeLikeNumber,
  stage: lingkeLikeStage, statusMap: LINGKE_LIKE_MAP, encoding: 'gb18030',
};

/** The record the tracking server gives for one number. */
export function lingkeLikeLookupUrl(number: string): string {
  return ginfoLookupUrl(LINGKE_LIKE_API, number);
}

export const adapter = ginfoAdapter(LINGKE_LIKE);
