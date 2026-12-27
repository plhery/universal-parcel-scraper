/**
 * The ParcelShop or locker where a parcel waits. Anyone's reply says only `ParcelShop`; the same request with the
 * delivery postcode names it, by its id in Evri's ParcelShop service or, for a parcel moved there on its way, whole.
 */
import { CarrierError, SchemaError } from '../../core/errors/index.js';
import type { CarrierResult } from '../../core/result/index.js';
import { dayHours, pickupHours, type PickupHours } from '../../core/result/pickupHours.js';
import type { PointAnswer } from '../../core/runner/postcodePoint.js';
import { cleanScalar } from '../../core/transport/text.js';
import { isRecord } from '../../core/types.js';
import { EVRI_UK_MOBILE_API, requestEvriUk, type MobileOptions } from './mobile.js';

/** Evri's ParcelShop finder, which takes the tracking service's key. */
export const EVRI_UK_SHOPS = 'https://api.hermesworld.co.uk/enterprise-parcelshop-api/v1/parcelshop/';
/** How long a parcel whose own reply names no shop is not asked again. */
const NO_SHOP_REST_MS = 6 * 3_600_000;

/** A British postcode as Evri's page sends it, in capitals without its space, or null for any other. */
export function evriUkPostcode(raw: string | null | undefined): string | null {
  const postcode = (raw ?? '').toUpperCase().replace(/\s+/g, '');
  return /^[A-Z]{1,2}\d[A-Z\d]?\d[A-Z]{2}$/.test(postcode) ? postcode : null;
}

/** A shop's name, then its address in one line; '' for one without an address. */
export function evriUkPoint(shop: Record<string, unknown>): string {
  const address = isRecord(shop.address) ? shop.address : {};
  const lines = ['line1', 'line2', 'line3', 'line4', 'line5', 'line6', 'postCode'].map(key => cleanScalar(address[key], 120))
    .filter((line, index, all) => /[\p{L}\d]/u.test(line) && all.indexOf(line) === index);
  return lines.length ? [cleanScalar(shop.description, 120), lines.join(', ')].filter(Boolean).join('\n') : '';
}

const WEEKDAYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
/** The shops whose hours are remembered. */
const MAX_SHOPS = 500;
/** Each shop's hours by the text of its point, which `PostcodePoints` keeps for as long and gives again without a request. */
const shopHours = new Map<string, { id: string; hours: PickupHours | null }>();

/** When a shop is open: an entry for each day it opens. A day left out, a Sunday most often, isn't said to be closed. */
export function evriUkHours(shop: Record<string, unknown>, readAt = new Date()): PickupHours | null {
  const entries: unknown[] = Array.isArray(shop.businessHours) ? shop.businessHours : [];
  const week = WEEKDAYS.map(day => {
    const own = entries.filter((entry): entry is Record<string, unknown> => isRecord(entry) && entry.dayOfWeek === day);
    return own.length ? dayHours(own.map(({ openTime, closeTime }) => [openTime, closeTime] as const)) : null;
  });
  return pickupHours({ time_zone: 'Europe/London', read_at: readAt.toISOString(), week });
}

/** The point of a shop, whose hours are remembered beside it, unless it has no id or another shop, or its locker, has the same name and address. */
function pointOf(shop: Record<string, unknown>): string {
  const point = evriUkPoint(shop);
  const id = cleanScalar(shop.parcelShopId, 32);
  const known = shopHours.get(point);
  const alone = Boolean(id) && (!known || known.id === id);
  shopHours.delete(point);
  if (point) shopHours.set(point, { id: alone ? id : '', hours: alone ? evriUkHours(shop) : null });
  for (const oldest of shopHours.keys()) {
    if (shopHours.size <= MAX_SHOPS) break;
    shopHours.delete(oldest);
  }
  return point;
}

/** The result with the hours of the shop its parcel waits at. */
export function withEvriUkHours(result: CarrierResult): CarrierResult {
  const hours = result.current_stage === 'ready_for_pickup' && result.pickup_point ? shopHours.get(result.pickup_point)?.hours : undefined;
  return hours ? { ...result, pickup_hours: hours } : result;
}

/** A shop as the parcel's reply calls it, for one the finder no longer lists: `TESCO - S10 1BP`, `EXPRESS SHOP BH10 7AS`. */
function shopName(raw: unknown): string {
  return cleanScalar(raw, 160).replace(/(?:\s+-)?\s+([A-Z]{1,2}\d[A-Z\d]? ?\d[A-Z]{2})$/, '\n$1');
}

/** The parcel's own reply for the postcode: Evri answers a wrong one with the reply it gives anyone, `REDACTED`. */
export async function readEvriUkShop(urn: string, postcode: string, options: MobileOptions): Promise<PointAnswer> {
  const deadline = performance.now() + options.timeoutMs;
  const endpoint = new URL(`${EVRI_UK_MOBILE_API}/parcels/`);
  endpoint.searchParams.set('uniqueIds', urn);
  endpoint.searchParams.set('postcode', postcode);
  const { payload } = await requestEvriUk(endpoint, options, deadline);
  const parcel: unknown = isRecord(payload) && Array.isArray(payload.results) && payload.results.length === 1 ? payload.results[0] : null;
  if (!isRecord(parcel) || parcel.uniqueId !== urn) throw new SchemaError('Evri UK', 'Evri UK did not return the requested parcel');
  if (parcel.discriminator === 'REDACTED') return { refused: true };
  if (parcel.discriminator !== 'FULL') throw new SchemaError('Evri UK', 'Evri UK returned an unknown kind of parcel');
  const diversion = isRecord(parcel.diversions) && isRecord(parcel.diversions.current) ? parcel.diversions.current : {};
  const point = isRecord(diversion.parcelShop) ? pointOf(diversion.parcelShop) : '';
  if (point) return { point };
  const id = cleanScalar(parcel.parcelShopId, 32);
  if (!/^[A-Z0-9]+$/i.test(id)) return { restMs: NO_SHOP_REST_MS };
  let named: string;
  try {
    const { payload: shop } = await requestEvriUk(new URL(`${EVRI_UK_SHOPS}${id}`), options, deadline);
    if (!isRecord(shop) || shop.parcelShopId !== id) throw new SchemaError('Evri UK', 'Evri UK did not return the requested ParcelShop');
    named = pointOf(shop);
  } catch (error) {
    // The finder answers 204 for a shop it does not list.
    if (!(error instanceof CarrierError) || error.status !== 204) throw error;
    named = shopName(parcel.parcelShopName);
  }
  return named ? { point: named } : { restMs: NO_SHOP_REST_MS };
}
