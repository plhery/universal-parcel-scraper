import { normalizeTrackingNumber } from '../../core/detection/index.js';
import { InvalidInputError } from '../../core/errors/index.js';
import { ginfoAdapter, ginfoLookupUrl, type GinfoTenant } from '../hgd/ginfo.js';
import { ginfoStatus } from '../hgd/ginfoStatus.js';
import statuses from './statuses.json' with { type: 'json' };

export const PROVIDER = 'Kunshan DPE';
/** Kunshan DPE's tracking server, where its site's form posts, over plain HTTP only. */
export const KUNSHAN_DPE_API = 'http://www.wfdpe.com/cgi-bin/GInfo.dll';
/** The site whose tracking form opens the server's page. */
export const KUNSHAN_DPE_SITE = 'http://www.wfdpe.com/';
// No Kunshan DPE number has been seen: letters and digits, with a digit, as the site's form takes them.
const NUMBER = /^(?=[A-Z]*\d)[A-Z0-9]{8,30}$/;

/** A waybill on Kunshan DPE's tracker, without spaces or hyphens. */
export function normalizeKunshanDpeNumber(raw: string): string {
  const number = typeof raw === 'string' && raw.length <= 64 ? normalizeTrackingNumber(raw) : '';
  if (!NUMBER.test(number)) throw new InvalidInputError(PROVIDER, 'Kunshan DPE waybills are 8 to 30 letters and digits');
  return number;
}

/** No Kunshan DPE row has been seen: the map is the wordings in `statuses.json`, then the shared wording rules. */
export const { stage: kunshanDpeStage, statusMap: KUNSHAN_DPE_MAP } = ginfoStatus(statuses.entries);

/** Kunshan DPE's tenant of the GInfo server, which answers in GB like the pages it serves. */
export const KUNSHAN_DPE: GinfoTenant = {
  carrier: 'kunshan-dpe', provider: PROVIDER, api: KUNSHAN_DPE_API, site: KUNSHAN_DPE_SITE, normalize: normalizeKunshanDpeNumber,
  stage: kunshanDpeStage, statusMap: KUNSHAN_DPE_MAP, encoding: 'gb18030',
};

/** The record the tracking server gives for one number. */
export function kunshanDpeLookupUrl(number: string): string {
  return ginfoLookupUrl(KUNSHAN_DPE_API, number);
}

export const adapter = ginfoAdapter(KUNSHAN_DPE);
