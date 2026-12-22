/**
 * ParcelPanel's tracking page on a Shopify shop, `<shop>/apps/parcelpanel`, under a language or not. Its script reads
 * the page's query: a number, `?nums=…`, read here with no request; or an order, by a link its emails sign
 * (`cwtrk_token=…`, or `cwtrk_sig=…` beside `order`) or by its number and the buyer,
 * `?order=<order number>&token=<the buyer>` (`email` in older links), where the token is the buyer's email written
 * backwards with `_-_` for its `@`, or a phone number as it is. The script asks an order of
 * `pp-proxy.parcelpanel.com/api/v2/tracking-info` with the shop's myshopify domain; the reply names each shipment's
 * number and courier, with the courier's tracking link, the status the page shows for it (`status_num`), the order's
 * number and when it was placed. An order number alone is not asked: the page needs the buyer beside it.
 */
import { normalizeTrackingNumber } from '../detection/normalize.js';
import { orderStage, shopOrder } from './order.js';
import { carrierFromName, courierParcel, linkParcel } from './parcel.js';
import { boundedText, deadlineSignal, requestHeaders, statusFailure } from './request.js';
import { appPath, storeDomain, storeName } from './storefront.js';
import type {
  ShopLinkFailure, ShopLinkParcel, ShopLinkResolution, ShopLinkResolveOptions, ShopOrder, ShopOrderStage, ShopTrackingLink,
} from './types.js';

const QUERY = 'https://pp-proxy.parcelpanel.com/api/v2/tracking-info';
const PAGE_PATH = appPath('parcelpanel');
const SIGNED_TOKEN = /^[\w-]{50}$/;
const SIGNATURE = /^[a-f\d]{64}$/;
const MOST_REPLY = 1024 * 1024;

/** A ParcelPanel tracking page's link, read without fetching it. */
export function parcelPanelLink(url: URL): ShopTrackingLink | undefined {
  if ((url.protocol !== 'https:' && url.protocol !== 'http:') || !PAGE_PATH.test(url.pathname)) return undefined;
  return { platform: 'parcelpanel', url: url.href, shop: storeName(url) };
}

/** The buyer a link's token names, as the page's script reads it. */
function buyer(token: string): string {
  return token.includes('_-_') ? [...token].reverse().join('').replace('_-_', '@') : token;
}

/** What the page asks for the order its query names, or nothing where it asks its visitor. */
function orderQuery(url: URL): Record<string, string> | undefined {
  const param = (name: string) => url.searchParams.get(name)?.trim() || undefined;
  const order = param('order');
  const signed = param('cwtrk_token');
  if (signed && SIGNED_TOKEN.test(signed)) return { cwtrk_token: signed };
  const signature = param('cwtrk_sig');
  if (order && signature && SIGNATURE.test(signature)) return { order, cwtrk_sig: signature };
  const named = param('email') ?? param('token');
  return order && named ? { order, email: buyer(named) } : undefined;
}

interface Shipment {
  track_number?: unknown;
  carrier_name?: unknown;
  companyCode?: unknown;
  url?: unknown;
  status_num?: { status?: unknown } | null;
  order_created_at?: unknown;
}

/**
 * The status the page shows for a shipment, by its stage. A shop adds statuses of its own (1002 to 1004), which give
 * none; `Order ready` and `Info received` are not shipped yet.
 */
const STAGES = new Map<number, ShopOrderStage>([
  [1001, 'ordered'],
  [1100, 'preparing'], [1, 'preparing'], [8, 'preparing'],
  // In transit, expired, failed attempt, exception, ready for pickup.
  [2, 'shipped'], [5, 'shipped'], [6, 'shipped'], [7, 'shipped'], [9, 'shipped'],
  [3, 'out_for_delivery'],
  [4, 'delivered'],
]);

function shipmentStage(shipment: Shipment): Pick<ShopLinkParcel, 'stage'> {
  const status = shipment.status_num?.status;
  const stage = status === undefined || status === null || status === '' ? undefined : STAGES.get(Number(status));
  return stage ? { stage } : {};
}

interface Reply {
  tracking?: unknown;
  order?: unknown;
}

function replyShipments(reply: unknown): { data: Reply; shipments: Shipment[] } | undefined {
  const data = (reply as { data?: Reply | null } | null)?.data;
  if (!data || typeof data !== 'object' || !Array.isArray(data.tracking)) return undefined;
  return { data, shipments: (data.tracking as (Shipment | null)[]).filter((entry): entry is Shipment => !!entry && typeof entry === 'object') };
}

/** The parcels of the page's reply, each with the stage the page shows, or why it names none. */
export function parcelPanelReplyParcels(reply: unknown): ShopLinkParcel[] | ShopLinkFailure {
  const read = replyShipments(reply);
  if (!read) return 'unavailable';
  if (!read.shipments.length) return 'not_found';
  const parcels = new Map<string, ShopLinkParcel>();
  for (const shipment of read.shipments) {
    const number = typeof shipment.track_number === 'string' ? shipment.track_number.trim() : '';
    if (!number) continue;
    const carrier = carrierFromName(shipment.carrier_name);
    const code = typeof shipment.companyCode === 'string' && shipment.companyCode.trim() ? shipment.companyCode.trim() : undefined;
    const parcel = courierParcel(number, { url: shipment.url, ...(carrier ? { carrier } : {}), ...(code ? { code } : {}) });
    const key = parcel && normalizeTrackingNumber(parcel.trackingNumber);
    if (parcel && key && !parcels.has(key)) parcels.set(key, { ...parcel, ...shipmentStage(shipment) });
  }
  // The items the shop has not shipped come as a shipment with no number.
  return parcels.size ? [...parcels.values()] : 'no_tracking_yet';
}

/** The order of the page's reply: its number, when it was placed, and the stage of its least advanced shipment. */
export function parcelPanelReplyOrder(reply: unknown): ShopOrder | undefined {
  const read = replyShipments(reply);
  if (!read?.shipments.length) return undefined;
  return shopOrder({
    number: read.data.order,
    placedAt: read.shipments.map((shipment) => shipment.order_created_at).find(Boolean),
    ...orderStage(read.shipments.map(shipmentStage)),
  });
}

export async function resolveParcelPanelLink(link: ShopTrackingLink, options: ShopLinkResolveOptions = {}): Promise<ShopLinkResolution> {
  const base = { platform: 'parcelpanel', ...(link.shop ? { shop: link.shop } : {}) } as const;
  const url = new URL(link.url);
  const number = url.searchParams.get('nums')?.trim();
  const parcel = number ? linkParcel(number) : undefined;
  if (parcel) return { ...base, status: 'resolved', parcels: [parcel] };
  const query = orderQuery(url);
  if (!query) return { ...base, status: 'unresolved', reason: 'unsupported' };
  const fetcher = options.fetcher ?? fetch;
  const signal = deadlineSignal(options);
  try {
    const found = await storeDomain(url, fetcher, signal, options);
    if ('reason' in found) return { ...base, status: 'unresolved', reason: found.reason };
    const response = await fetcher(`${QUERY}?${new URLSearchParams({ ...query, shop: found.domain, lang: 'en' })}`, {
      headers: requestHeaders(options, 'application/json, */*'),
      signal: signal(), redirect: 'manual', credentials: 'omit', referrerPolicy: 'no-referrer',
    });
    if (!response.ok) {
      await response.body?.cancel().catch(() => undefined);
      return { ...base, status: 'unresolved', reason: statusFailure(response.status) };
    }
    let reply: unknown;
    try {
      reply = JSON.parse(await boundedText(response, MOST_REPLY));
    } catch {
      return { ...base, status: 'unresolved', reason: 'unavailable' };
    }
    const parcels = parcelPanelReplyParcels(reply);
    const order = parcelPanelReplyOrder(reply);
    const known = order ? { order } : {};
    return Array.isArray(parcels) ? { ...base, status: 'resolved', parcels, ...known } : { ...base, status: 'unresolved', reason: parcels, ...known };
  } catch (error) {
    if (options.signal?.aborted) throw error;
    return { ...base, status: 'unresolved', reason: 'unavailable' };
  }
}
