/**
 * bpost's mailed tracking links. Its notification emails open its tracker with the parcel's barcode encrypted,
 * `track.bpost.cloud/btr/web/#/search?…&itemCode2=<48 hexadecimal digits>&postalCode=…`, and most print the barcode
 * nowhere else. The tracker's own page hands that code to its API with `enc=true`, which answers with the item, no
 * postcode needed. The link is kept without the postcode, and of the answer only the item's barcode is read.
 */
import { boundedText, deadlineSignal, requestHeaders, statusFailure } from './request.js';
import type { ShopLinkFailure, ShopLinkResolution, ShopLinkResolveOptions, ShopTrackingLink } from './types.js';

const PAGE = 'https://track.bpost.cloud/btr/web/#/search?itemCode2=';
const ITEMS = 'https://track.bpost.cloud/track/items';
const MAILED_CODE = /^#\/search\?(?:.*&)?itemCode2=([0-9a-f]{48})(?:&|$)/i;
const MOST_BYTES = 1_000_000;

/** The tracker's page as bpost's emails link it, with the encrypted barcode alone. */
export function bpostMailedLink(url: URL): ShopTrackingLink | undefined {
  if (!['track.bpost.cloud', 'track.bpost.be'].includes(url.hostname.toLowerCase()) || !/^\/btr\/web\/?$/.test(url.pathname)) return undefined;
  const code = MAILED_CODE.exec(url.hash)?.[1];
  return code ? { platform: 'redirect', url: PAGE + code } : undefined;
}

const record = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);
const unresolved = (reason: ShopLinkFailure): ShopLinkResolution => ({ platform: 'redirect', status: 'unresolved', reason });

/** The parcel a mailed link's code stands for, or why it named none; nothing for any other link. */
export async function resolveBpostMailedLink(link: ShopTrackingLink, options: ShopLinkResolveOptions = {}): Promise<ShopLinkResolution | undefined> {
  if (!link.url.startsWith(PAGE)) return undefined;
  const fetcher = options.fetcher ?? fetch;
  let payload: unknown;
  try {
    const response = await fetcher(`${ITEMS}?itemIdentifier=${link.url.slice(PAGE.length)}&enc=true`, {
      headers: requestHeaders(options, 'application/json'), signal: deadlineSignal(options)(), redirect: 'error', credentials: 'omit',
      referrerPolicy: 'no-referrer',
    });
    if (!response.ok) {
      await response.body?.cancel().catch(() => undefined);
      return unresolved(statusFailure(response.status));
    }
    payload = JSON.parse(await boundedText(response, MOST_BYTES));
  } catch (error) {
    if (options.signal?.aborted) throw error;
    return unresolved('unavailable');
  }
  if (record(payload) && payload.error === 'NO_DATA_FOUND') return unresolved('not_found');
  const items = record(payload) && Array.isArray(payload.items) ? payload.items.filter(record) : [];
  const trackingNumber = items.length === 1 ? items[0]!.itemCode : undefined;
  if (typeof trackingNumber !== 'string' || !/^(?=.*\d{8})[A-Z0-9]{10,30}$/.test(trackingNumber)) return unresolved('unavailable');
  return { platform: 'redirect', status: 'resolved', parcels: [{ trackingNumber, carrier: 'bpost', confidence: 'high' }] };
}
