import { normalizeTrackingNumber } from '../../core/detection/index.js';
import { InvalidInputError } from '../../core/errors/index.js';
import { ginfoAdapter, ginfoLookupUrl, type GinfoTenant } from '../hgd/ginfo.js';
import { ginfoStatus } from '../hgd/ginfoStatus.js';
import statuses from './statuses.json' with { type: 'json' };

export const PROVIDER = 'VPS Logistics';
/** VPS Logistics's tracking server, where its site's form posts, over plain HTTP only. */
export const VPS_LOGISTICS_API = 'http://www.vps-logistics.com/cgi-bin/GInfo.dll';
/** The site whose tracking form opens the server's page. */
export const VPS_LOGISTICS_SITE = 'http://www.vps-logistics.com/';
// No VPS Logistics number has been seen: letters and digits, with a digit, as the site's form takes them.
const NUMBER = /^(?=[A-Z]*\d)[A-Z0-9]{8,30}$/;

/** A waybill on VPS Logistics's tracker, without spaces or hyphens. */
export function normalizeVpsLogisticsNumber(raw: string): string {
  const number = typeof raw === 'string' && raw.length <= 64 ? normalizeTrackingNumber(raw) : '';
  if (!NUMBER.test(number)) throw new InvalidInputError(PROVIDER, 'VPS Logistics waybills are 8 to 30 letters and digits');
  return number;
}

/** No VPS Logistics row has been seen: the map is the wordings in `statuses.json`, then the shared wording rules. */
export const { stage: vpsLogisticsStage, statusMap: VPS_LOGISTICS_MAP } = ginfoStatus(statuses.entries);

/** VPS Logistics's tenant of the GInfo server, which answers in GB like the pages it serves. */
export const VPS_LOGISTICS: GinfoTenant = {
  carrier: 'vps-logistics', provider: PROVIDER, api: VPS_LOGISTICS_API, site: VPS_LOGISTICS_SITE, normalize: normalizeVpsLogisticsNumber,
  stage: vpsLogisticsStage, statusMap: VPS_LOGISTICS_MAP, encoding: 'gb18030',
};

/** The record the tracking server gives for one number. */
export function vpsLogisticsLookupUrl(number: string): string {
  return ginfoLookupUrl(VPS_LOGISTICS_API, number);
}

export const adapter = ginfoAdapter(VPS_LOGISTICS);
