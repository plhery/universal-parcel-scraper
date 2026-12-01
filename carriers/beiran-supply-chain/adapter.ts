import { normalizeTrackingNumber } from '../../core/detection/index.js';
import { InvalidInputError } from '../../core/errors/index.js';
import { ginfoAdapter, ginfoLookupUrl, type GinfoTenant } from '../hgd/ginfo.js';
import { ginfoStatus } from '../hgd/ginfoStatus.js';
import statuses from './statuses.json' with { type: 'json' };

export const PROVIDER = 'Beiran Supply Chain';
/** Beiran Supply Chain's tracking server, where its site's form posts, over plain HTTP only. */
export const BEIRAN_SUPPLY_CHAIN_API = 'http://www.tengfeikd.com/cgi-bin/GInfo.dll';
/** The site whose tracking form opens the server's page. */
export const BEIRAN_SUPPLY_CHAIN_SITE = 'http://www.tengfeikd.com/';
// No Beiran Supply Chain number has been seen: letters and digits, with a digit, as the site's form takes them.
const NUMBER = /^(?=[A-Z]*\d)[A-Z0-9]{8,30}$/;

/** A waybill on Beiran Supply Chain's tracker, without spaces or hyphens. */
export function normalizeBeiranSupplyChainNumber(raw: string): string {
  const number = typeof raw === 'string' && raw.length <= 64 ? normalizeTrackingNumber(raw) : '';
  if (!NUMBER.test(number)) throw new InvalidInputError(PROVIDER, 'Beiran Supply Chain waybills are 8 to 30 letters and digits');
  return number;
}

/** No Beiran Supply Chain row has been seen: the map is the wordings in `statuses.json`, then the shared wording rules. */
export const { stage: beiranSupplyChainStage, statusMap: BEIRAN_SUPPLY_CHAIN_MAP } = ginfoStatus(statuses.entries);

/** Beiran Supply Chain's tenant of the GInfo server, which answers in GB like the pages it serves. */
export const BEIRAN_SUPPLY_CHAIN: GinfoTenant = {
  carrier: 'beiran-supply-chain', provider: PROVIDER, api: BEIRAN_SUPPLY_CHAIN_API, site: BEIRAN_SUPPLY_CHAIN_SITE, normalize: normalizeBeiranSupplyChainNumber,
  stage: beiranSupplyChainStage, statusMap: BEIRAN_SUPPLY_CHAIN_MAP, encoding: 'gb18030',
};

/** The record the tracking server gives for one number. */
export function beiranSupplyChainLookupUrl(number: string): string {
  return ginfoLookupUrl(BEIRAN_SUPPLY_CHAIN_API, number);
}

export const adapter = ginfoAdapter(BEIRAN_SUPPLY_CHAIN);
