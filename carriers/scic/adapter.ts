import { normalizeTrackingNumber } from '../../core/detection/index.js';
import { InvalidInputError } from '../../core/errors/index.js';
import { ginfoAdapter, ginfoLookupUrl, type GinfoTenant } from '../hgd/ginfo.js';
import { ginfoStatus } from '../hgd/ginfoStatus.js';
import statuses from './statuses.json' with { type: 'json' };

export const PROVIDER = 'Sino-Canada International Courier';
/** Sino-Canada International Courier's tracking server, where its site's form posts, over plain HTTP only. */
export const SCIC_API = 'http://scicglobal.com/cgi-bin/GInfo.dll';
/** The site whose tracking form opens the server's page. */
export const SCIC_SITE = 'http://scicglobal.com/';
// No Sino-Canada International Courier number has been seen: letters and digits, with a digit, as the site's form takes them.
const NUMBER = /^(?=[A-Z]*\d)[A-Z0-9]{8,30}$/;

/** A waybill on Sino-Canada International Courier's tracker, without spaces or hyphens. */
export function normalizeScicNumber(raw: string): string {
  const number = typeof raw === 'string' && raw.length <= 64 ? normalizeTrackingNumber(raw) : '';
  if (!NUMBER.test(number)) throw new InvalidInputError(PROVIDER, 'Sino-Canada International Courier waybills are 8 to 30 letters and digits');
  return number;
}

/** No Sino-Canada International Courier row has been seen: the map is the wordings in `statuses.json`, then the shared wording rules. */
export const { stage: scicStage, statusMap: SCIC_MAP } = ginfoStatus(statuses.entries);

/** Sino-Canada International Courier's tenant of the GInfo server, which answers in GB like the pages it serves. */
export const SCIC: GinfoTenant = {
  carrier: 'scic', provider: PROVIDER, api: SCIC_API, site: SCIC_SITE, normalize: normalizeScicNumber,
  stage: scicStage, statusMap: SCIC_MAP, encoding: 'gb18030',
};

/** The record the tracking server gives for one number. */
export function scicLookupUrl(number: string): string {
  return ginfoLookupUrl(SCIC_API, number);
}

export const adapter = ginfoAdapter(SCIC);
