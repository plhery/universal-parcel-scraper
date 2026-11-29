import { lanqiaoPageAdapter, lanqiaoPageLookupUrl, lanqiaoPageUrl } from './lanqiaoPage.js';
import { LONGXINSHUN } from './parser.js';

export { normalizeLxsNumber, parseLxs } from './parser.js';

/** The firm's tracking page for one number, which looks it up on load. */
export const lxsPageUrl = (number: string): string => lanqiaoPageUrl(LONGXINSHUN.companyId, number);

/** The lookup that page sends for one number under the firm's company id. */
export const lxsLookupUrl = (number: string): string => lanqiaoPageLookupUrl(LONGXINSHUN.companyId, number);

export const adapter = lanqiaoPageAdapter(LONGXINSHUN);
