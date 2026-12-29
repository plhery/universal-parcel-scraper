/**
 * Seven Senders' tracking pages, `trackingpages.com/<page id>/<order>`, one page id per shop. The order in the path is
 * the shop's or Seven Senders' own id, whatever it looks like, never a carrier's number. The page's script asks
 * `tracking-page-api.track.aws.sevensenders.com/tracking-pages/<page id>/<order>` with no key, and so does the
 * resolver. The reply names each shipment's number, its carrier with the country of its network, the carrier's
 * tracking link and the shipment's latest event, and says where the order stands. The order's `id` there is Seven
 * Senders' own and is not given. A link can end with the recipient's postcode, which the API does not need: it is left
 * out of the link and of the request.
 */
import type { CarrierId } from '#catalog';
import { normalizeTrackingNumber } from '../detection/normalize.js';
import { orderStage, shopOrder, stageCodes, zonedInstant } from './order.js';
import { carrierFromName, courierParcel } from './parcel.js';
import { boundedText, deadlineSignal, requestHeaders, statusFailure } from './request.js';
import type {
  ShopLinkFailure, ShopLinkParcel, ShopLinkResolution, ShopLinkResolveOptions, ShopOrder, ShopTrackingLink,
} from './types.js';

const HOST = /^(?:www\.)?trackingpages\.com$/;
const API = 'https://tracking-page-api.track.aws.sevensenders.com/tracking-pages';
const PATH = /^\/([a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12})\/([^/]{1,200})(?:\/|$)/i;
/** An order's id holds a digit: `<orderId>` and `%trackid%` are a mail template's own words. */
const ORDER = /^(?=\P{Nd}*\p{Nd})[\p{L}\p{N}#/._ ~-]{1,100}$/u;
const MOST_REPLY = 1024 * 1024;

/** The page and the order a link's path names, as the API takes them: `<page id>/<order>`. */
function pageOrder(url: URL): string | undefined {
  const [, page, order] = PATH.exec(url.pathname) ?? [];
  if (!page || !order) return undefined;
  try {
    const id = decodeURIComponent(order);
    return ORDER.test(id) ? `${page}/${encodeURIComponent(id)}` : undefined;
  } catch {
    return undefined;
  }
}

/** A Seven Senders tracking page's link, read without fetching it. */
export function sevenSendersLink(url: URL): ShopTrackingLink | undefined {
  if ((url.protocol !== 'https:' && url.protocol !== 'http:') || !HOST.test(url.hostname.toLowerCase())) return undefined;
  const order = pageOrder(url);
  return order ? { platform: 'sevensenders', url: `https://trackingpages.com/${order}` } : undefined;
}

interface Dated {
  icon?: unknown;
  date?: unknown;
}

interface Shipment {
  carrier?: { name?: unknown; countryCode?: unknown; trackingCode?: unknown; trackingUrl?: unknown } | null;
  isReturnParcel?: unknown;
  lastEvent?: Dated | null;
}

/** The page's icon for a shipment's latest event, by the stage it shows; a return's and a notice's show none. */
const shipmentStageOf = stageCodes({
  preparing: ['new', 'transmission'],
  shipped: ['pickup', 'hub-scan', 'delivery-international', 'delivery-failed', 'delivery-pickup-point'],
  out_for_delivery: ['delivery-active'],
  delivered: ['delivery-success', 'delivery-completed'],
});

/** The page's icon for the order. A returned or refunded order's shows none. */
const orderStageOf = stageCodes({
  ordered: ['created', 'payed'],
  preparing: ['produced', 'prepared'],
  shipped: ['shipped'],
  delivered: ['completed'],
  cancelled: ['cancelled'],
});

/**
 * A shipment's stage and when it reached it. Most carriers' times end in their local offset. Some end in `+00:00` where
 * the clock is another, as DHL's in France in summer: they may be local times marked so, and date nothing.
 */
function shipmentStage({ lastEvent }: Shipment): Pick<ShopLinkParcel, 'stage' | 'stageAt'> {
  const stage = shipmentStageOf(lastEvent?.icon);
  const at = typeof lastEvent?.date === 'string' && !/(?:Z|[+-]00:?00)$/i.test(lastEvent.date) ? zonedInstant(lastEvent.date) : undefined;
  return stage ? { stage, ...(at ? { stageAt: at } : {}) } : {};
}

/** The carrier a name and the country of its network name: "DPD" and "de" are DPD Germany, and "UPS" is UPS in any. */
function networkNamed(name: unknown, country: unknown): CarrierId | undefined {
  const region = typeof country === 'string' && /^[a-z]{2}$/i.test(country) ? new Intl.DisplayNames(['en'], { type: 'region' }).of(country.toUpperCase()) : undefined;
  return (typeof name === 'string' && region ? carrierFromName(`${name} ${region}`) : undefined) ?? carrierFromName(name);
}

interface Read {
  /** The order's shipments to the buyer. */
  shipments: Shipment[];
  order: Dated;
}

/** The reply's order, or why there is none: an id the page does not know answers `tracking: null`, a sample id a made-up order. */
function replyOrder(reply: unknown): Read | ShopLinkFailure {
  const tracking = (reply as { tracking?: unknown } | null)?.tracking as { order?: { lastEvent?: Dated | null } | null; shipments?: unknown; isDummy?: unknown } | null | undefined;
  if (tracking === null || tracking?.isDummy === true) return 'not_found';
  if (typeof tracking !== 'object' || !Array.isArray(tracking.shipments)) return 'unavailable';
  return {
    shipments: (tracking.shipments as (Shipment | null)[])
      .filter((shipment): shipment is Shipment => !!shipment && typeof shipment === 'object' && shipment.isReturnParcel !== true),
    order: tracking.order?.lastEvent ?? {},
  };
}

/** The parcels of the page's reply, returns left out, each with the stage the page shows, or why it names none. */
export function sevenSendersReplyParcels(reply: unknown): ShopLinkParcel[] | ShopLinkFailure {
  const read = replyOrder(reply);
  if (typeof read === 'string') return read;
  const parcels = new Map<string, ShopLinkParcel>();
  for (const shipment of read.shipments) {
    const { name, countryCode, trackingCode, trackingUrl } = shipment.carrier ?? {};
    if (typeof trackingCode !== 'string' || !trackingCode.trim()) continue;
    const carrier = networkNamed(name, countryCode);
    const parcel = courierParcel(trackingCode, { url: trackingUrl, ...(carrier ? { carrier } : {}) });
    const key = parcel && normalizeTrackingNumber(parcel.trackingNumber);
    if (parcel && key && !parcels.has(key)) parcels.set(key, { ...parcel, ...shipmentStage(shipment) });
  }
  if (parcels.size) return [...parcels.values()];
  // The page keeps an old order without its shipments, so one that has ended no longer shows its parcel.
  const stage = orderStageOf(read.order.icon);
  return read.shipments.length || (stage && stage !== 'delivered') ? 'no_tracking_yet' : 'not_found';
}

/**
 * Where the page's reply places the order: at its least advanced shipment, or as the order says where none shows a
 * stage. A cancelled order is cancelled, whatever its shipments show.
 */
export function sevenSendersReplyOrder(reply: unknown): ShopOrder | undefined {
  const read = replyOrder(reply);
  if (typeof read === 'string') return undefined;
  const stage = orderStageOf(read.order.icon);
  const shipped = orderStage(read.shipments.map(shipmentStage));
  return shipped.stage && stage !== 'cancelled' ? shopOrder(shipped) : stage && shopOrder({ stage, stageAt: read.order.date });
}

export async function resolveSevenSendersLink(link: ShopTrackingLink, options: ShopLinkResolveOptions = {}): Promise<ShopLinkResolution> {
  const base = { platform: 'sevensenders' } as const;
  const order = pageOrder(new URL(link.url));
  if (!order) return { ...base, status: 'unresolved', reason: 'unsupported' };
  try {
    const response = await (options.fetcher ?? fetch)(`${API}/${order}?language=en`, {
      headers: requestHeaders(options, 'application/json'),
      signal: deadlineSignal(options)(), redirect: 'manual', credentials: 'omit', referrerPolicy: 'no-referrer',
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
    const parcels = sevenSendersReplyParcels(reply);
    if (parcels === 'not_found') return { ...base, status: 'unresolved', reason: parcels };
    const shown = sevenSendersReplyOrder(reply);
    const known = shown ? { order: shown } : {};
    return Array.isArray(parcels) ? { ...base, status: 'resolved', parcels, ...known } : { ...base, status: 'unresolved', reason: parcels, ...known };
  } catch (error) {
    if (options.signal?.aborted) throw error;
    return { ...base, status: 'unresolved', reason: 'unavailable' };
  }
}
