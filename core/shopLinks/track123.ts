/**
 * Track123's tracking page on a Shopify shop, `<shop>/apps/track123`, under the language a shop selling abroad puts
 * first (`<shop>/en-us/apps/track123`). Its script writes what was searched into the page's query: numbers,
 * `?nums=…`, read with no request; or an order, `?order=<order number>&id=<the buyer's email in base64>`, or
 * `?order=` alone where the shop lets its buyers search by order number. The script asks an order of
 * `shp.track123.com/shopify/api/order/anonymous-query` with the shop's myshopify domain, which the page names as
 * `Shopify.shop`; the reply's packages name each one's number and courier, with the courier's tracking link, and the
 * status the page shows for it (`transit_display_status`); the order gives its name and whether it was cancelled.
 */
import { normalizeTrackingNumber } from '../detection/normalize.js';
import { orderStage, shopOrder, stageCodes } from './order.js';
import { carrierFromName, courierParcel, linkParcel } from './parcel.js';
import { boundedText, deadlineSignal, requestHeaders, statusFailure } from './request.js';
import { appPath, storeDomain, storeName } from './storefront.js';
import type { ShopLinkFailure, ShopLinkParcel, ShopLinkResolution, ShopLinkResolveOptions, ShopOrder, ShopTrackingLink } from './types.js';

const QUERY = 'https://shp.track123.com/shopify/api/order/anonymous-query';
const PAGE_PATH = appPath('track123');
/** The most numbers one link lists. */
const MOST_NUMBERS = 10;
const MOST_REPLY = 1024 * 1024;

/** A query value as the page's script reads it, decoded with its `+` kept, as base64 writes it. */
function rawParam(url: URL, name: string): string | undefined {
  for (const part of url.search.slice(1).split('&')) {
    const at = part.indexOf('=');
    if ((at < 0 ? part : part.slice(0, at)) !== name) continue;
    try {
      return decodeURIComponent(at < 0 ? '' : part.slice(at + 1)).trim() || undefined;
    } catch {
      return undefined;
    }
  }
  return undefined;
}

/** The buyer's email the link writes in base64, as the page's script reads it. */
function email(id: string | undefined): string | undefined {
  if (!id) return undefined;
  try {
    const text = new TextDecoder('utf-8', { fatal: true }).decode(Uint8Array.from(atob(id), (char) => char.charCodeAt(0))).trim();
    return /^[^\s@]+@[^\s@]+$/.test(text) ? text : undefined;
  } catch {
    return undefined;
  }
}

/** A Track123 tracking page's link, read without fetching it. */
export function track123Link(url: URL): ShopTrackingLink | undefined {
  if ((url.protocol !== 'https:' && url.protocol !== 'http:') || !PAGE_PATH.test(url.pathname)) return undefined;
  return { platform: 'track123', url: url.href, shop: storeName(url) };
}

/** The parcels a page's `nums` names, each once. */
function numberParcels(nums: string): ShopLinkParcel[] {
  const parcels = new Map<string, ShopLinkParcel>();
  for (const number of nums.replace(/\s+/g, '').split(',').slice(0, MOST_NUMBERS)) {
    const parcel = linkParcel(number);
    const key = parcel && normalizeTrackingNumber(parcel.trackingNumber);
    if (parcel && key && !parcels.has(key)) parcels.set(key, parcel);
  }
  return [...parcels.values()];
}

interface Package {
  tracking_number?: unknown;
  courier?: { query_link?: unknown; courier_name_e_n?: unknown; courier_code?: unknown } | null;
  transit_display_status?: unknown;
  transit_status?: unknown;
}

interface Track123Order {
  no_query_data?: unknown;
  order_packages?: unknown;
  order_name?: unknown;
  status?: unknown;
}

/** The status the page shows for a package by its stage; a label alone is not yet shipped. */
const packageStageOf = stageCodes({
  ordered: ['ordered'],
  preparing: ['order_ready', 'info_received'],
  shipped: ['in_transit', 'failed_attempt', 'exception', 'expired'],
  out_for_delivery: ['out_for_delivery'],
  delivered: ['delivered'],
});

function packageStage(entry: Package): Pick<ShopLinkParcel, 'stage'> {
  const stage = packageStageOf(entry.transit_display_status) ?? (packageStageOf(entry.transit_status) === 'delivered' ? 'delivered' : undefined);
  return stage ? { stage } : {};
}

/** The order of the query's reply: the page's script reads the reply itself, or one wrapped in `data`, as Track123's other answers are. */
function replyOrder(reply: unknown): Track123Order | undefined {
  const answer = reply as (Track123Order & { data?: unknown }) | null;
  const order = answer && ('no_query_data' in answer || 'order_packages' in answer) ? answer : answer?.data as Track123Order | undefined;
  return order && typeof order === 'object' ? order : undefined;
}

/** The parcels of the order query's reply, each with the stage its page shows, or why it names none. */
export function track123ReplyParcels(reply: unknown): ShopLinkParcel[] | ShopLinkFailure {
  const order = replyOrder(reply);
  if (!order) return 'unavailable';
  if (order.no_query_data === true) return 'not_found';
  if (!Array.isArray(order.order_packages)) return 'unavailable';
  const parcels = new Map<string, ShopLinkParcel>();
  for (const entry of order.order_packages as Package[]) {
    const number = typeof entry?.tracking_number === 'string' ? entry.tracking_number.trim() : '';
    if (!number) continue;
    const courier = entry.courier ?? {};
    const url = typeof courier.query_link === 'string' ? courier.query_link.replace(/#\{trackingNo\}/g, encodeURIComponent(number)) : undefined;
    const carrier = carrierFromName(courier.courier_name_e_n);
    const code = typeof courier.courier_code === 'string' && courier.courier_code.trim() ? courier.courier_code.trim() : undefined;
    const parcel = courierParcel(number, { url, ...(carrier ? { carrier } : {}), ...(code ? { code } : {}) });
    const key = parcel && normalizeTrackingNumber(parcel.trackingNumber);
    if (parcel && key && !parcels.has(key)) parcels.set(key, { ...parcel, ...packageStage(entry) });
  }
  // An order the shop has not shipped lists packages with no number yet.
  return parcels.size ? [...parcels.values()] : 'no_tracking_yet';
}

/**
 * The order of the query's reply: its name as the page shows it, else the number the link asked for, and its stage:
 * cancelled, else that of its least advanced package, one with no number yet included.
 */
export function track123ReplyOrder(reply: unknown, asked?: string): ShopOrder | undefined {
  const order = replyOrder(reply);
  if (!order || order.no_query_data === true || !Array.isArray(order.order_packages)) return undefined;
  const packages = (order.order_packages as (Package | null)[]).filter((entry): entry is Package => !!entry && typeof entry === 'object');
  const name = typeof order.order_name === 'string' && order.order_name.trim() ? order.order_name : asked;
  const cancelled = typeof order.status === 'string' && /^cancel+ed$/i.test(order.status.trim());
  return shopOrder({ number: name, ...(cancelled ? { stage: 'cancelled' as const } : orderStage(packages.map(packageStage))) });
}

export async function resolveTrack123Link(link: ShopTrackingLink, options: ShopLinkResolveOptions = {}): Promise<ShopLinkResolution> {
  const base = { platform: 'track123', ...(link.shop ? { shop: link.shop } : {}) } as const;
  const url = new URL(link.url);
  const nums = rawParam(url, 'nums');
  if (nums) {
    const parcels = numberParcels(nums);
    return parcels.length ? { ...base, status: 'resolved', parcels } : { ...base, status: 'unresolved', reason: 'unsupported' };
  }
  const order = rawParam(url, 'order');
  if (!order) return { ...base, status: 'unresolved', reason: 'unsupported' };
  const buyer = email(rawParam(url, 'id'));
  const fetcher = options.fetcher ?? fetch;
  const signal = deadlineSignal(options);
  try {
    const found = await storeDomain(url, fetcher, signal, options);
    if ('reason' in found) return { ...base, status: 'unresolved', reason: found.reason };
    const response = await fetcher(QUERY, {
      method: 'POST',
      headers: { ...requestHeaders(options, 'application/json, */*'), 'Content-Type': 'application/json;charset=utf8' },
      body: JSON.stringify({ source_type: 1, locale: 'en', store_domain: found.domain, select_type: 1, ...(buyer ? { email: buyer } : {}), order_or_number: order }),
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
    const parcels = track123ReplyParcels(reply);
    const read = track123ReplyOrder(reply, order);
    const known = read ? { order: read } : {};
    return Array.isArray(parcels) ? { ...base, status: 'resolved', parcels, ...known } : { ...base, status: 'unresolved', reason: parcels, ...known };
  } catch (error) {
    if (options.signal?.aborted) throw error;
    return { ...base, status: 'unresolved', reason: 'unavailable' };
  }
}
