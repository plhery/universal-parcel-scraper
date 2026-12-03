import { fareyeAdapter, fareyeSearchPage, fareyeSearchUrl, fareyeStatusesUrl, FarEyeTracker, type FarEyeOptions } from './fareye.js';
import { E24_ORIGIN, E24_TENANT } from './parser.js';

export { E24_ORIGIN, E24_SEARCH_KEY, normalizeE24Number, parseE24 } from './parser.js';

export const E24_SEARCH = `${E24_ORIGIN}/app/rest/get_universal_tracking_url`;
export const E24_STATUSES = `${E24_ORIGIN}/app/rest/get_last_mile_and_status_details`;

/** E24's public search page for a number, the page a person opens. */
export const e24SearchPage = (number: string) => fareyeSearchPage(E24_TENANT, number);

/** The search the page makes for a number, in English. */
export const e24SearchUrl = (number: string) => fareyeSearchUrl(E24_TENANT, number);

/** The statuses of the parcel the page's token names, as the page asks them. */
export const e24StatusesUrl = (token: string) => fareyeStatusesUrl(E24_TENANT, token);

/** E24's search on FarEye: the search for the number, then the statuses of the first page it gives. */
export class E24Tracker extends FarEyeTracker {
  constructor(options: FarEyeOptions = {}) {
    super(E24_TENANT, options);
  }
}

// No recognition: no detection rule offers E24 for its numbers, which share the shape of other hexadecimal ids.
export const adapter = fareyeAdapter(E24_TENANT);
