import { normalizeTrackingNumber } from '../../core/detection/index.js';
import { InvalidInputError } from '../../core/errors/index.js';
import { ginfoAdapter, ginfoLookupUrl, type GinfoTenant } from '../hgd/ginfo.js';
import { ginfoStatus } from '../hgd/ginfoStatus.js';
import statuses from './statuses.json' with { type: 'json' };

export const PROVIDER = 'Blueair Logistics';
/** Blueair Logistics's tracking server, where its site's form posts, over plain HTTP only. */
export const BLUEAIR_LOGISTICS_API = 'http://blueairex.ebaidi.com/cgi-bin/GInfo.dll';
/** The site whose tracking form opens the server's page. */
export const BLUEAIR_LOGISTICS_SITE = 'http://www.blueairex.com/';
// No Blueair Logistics number has been seen: letters and digits, with a digit, as the site's form takes them.
const NUMBER = /^(?=[A-Z]*\d)[A-Z0-9]{8,30}$/;

/** A waybill on Blueair Logistics's tracker, without spaces or hyphens. */
export function normalizeBlueairLogisticsNumber(raw: string): string {
  const number = typeof raw === 'string' && raw.length <= 64 ? normalizeTrackingNumber(raw) : '';
  if (!NUMBER.test(number)) throw new InvalidInputError(PROVIDER, 'Blueair Logistics waybills are 8 to 30 letters and digits');
  return number;
}

/** No Blueair Logistics row has been seen: the map is the wordings in `statuses.json`, then the shared wording rules. */
export const { stage: blueairLogisticsStage, statusMap: BLUEAIR_LOGISTICS_MAP } = ginfoStatus(statuses.entries);

/** Blueair Logistics's tenant of the GInfo server, which answers in GB like the pages it serves. */
export const BLUEAIR_LOGISTICS: GinfoTenant = {
  carrier: 'blueair-logistics', provider: PROVIDER, api: BLUEAIR_LOGISTICS_API, site: BLUEAIR_LOGISTICS_SITE, normalize: normalizeBlueairLogisticsNumber,
  stage: blueairLogisticsStage, statusMap: BLUEAIR_LOGISTICS_MAP, encoding: 'gb18030',
};

/** The record the tracking server gives for one number. */
export function blueairLogisticsLookupUrl(number: string): string {
  return ginfoLookupUrl(BLUEAIR_LOGISTICS_API, number);
}

export const adapter = ginfoAdapter(BLUEAIR_LOGISTICS);
