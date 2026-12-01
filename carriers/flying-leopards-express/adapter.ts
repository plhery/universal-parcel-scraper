import { normalizeTrackingNumber } from '../../core/detection/index.js';
import { InvalidInputError } from '../../core/errors/index.js';
import { ginfoAdapter, ginfoLookupUrl, type GinfoTenant } from '../hgd/ginfo.js';
import { ginfoStatus } from '../hgd/ginfoStatus.js';
import statuses from './statuses.json' with { type: 'json' };

export const PROVIDER = 'Flying Leopards Express';
/** Flying Leopards Express's tracking server, where its site's form posts, over plain HTTP only. */
export const FLYING_LEOPARDS_EXPRESS_API = 'http://www.njfeibao.com/cgi-bin/GInfo.dll';
/** The site whose tracking form opens the server's page. */
export const FLYING_LEOPARDS_EXPRESS_SITE = 'http://njfeibao.com/';
// No Flying Leopards Express number has been seen: letters and digits, with a digit, as the site's form takes them.
const NUMBER = /^(?=[A-Z]*\d)[A-Z0-9]{8,30}$/;

/** A waybill on Flying Leopards Express's tracker, without spaces or hyphens. */
export function normalizeFlyingLeopardsExpressNumber(raw: string): string {
  const number = typeof raw === 'string' && raw.length <= 64 ? normalizeTrackingNumber(raw) : '';
  if (!NUMBER.test(number)) throw new InvalidInputError(PROVIDER, 'Flying Leopards Express waybills are 8 to 30 letters and digits');
  return number;
}

/** No Flying Leopards Express row has been seen: the map is the wordings in `statuses.json`, then the shared wording rules. */
export const { stage: flyingLeopardsExpressStage, statusMap: FLYING_LEOPARDS_EXPRESS_MAP } = ginfoStatus(statuses.entries);

/** Flying Leopards Express's tenant of the GInfo server, which answers in GB like the pages it serves. */
export const FLYING_LEOPARDS_EXPRESS: GinfoTenant = {
  carrier: 'flying-leopards-express', provider: PROVIDER, api: FLYING_LEOPARDS_EXPRESS_API, site: FLYING_LEOPARDS_EXPRESS_SITE, normalize: normalizeFlyingLeopardsExpressNumber,
  stage: flyingLeopardsExpressStage, statusMap: FLYING_LEOPARDS_EXPRESS_MAP, encoding: 'gb18030',
};

/** The record the tracking server gives for one number. */
export function flyingLeopardsExpressLookupUrl(number: string): string {
  return ginfoLookupUrl(FLYING_LEOPARDS_EXPRESS_API, number);
}

export const adapter = ginfoAdapter(FLYING_LEOPARDS_EXPRESS);
