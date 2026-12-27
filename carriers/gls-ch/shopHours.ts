import { DateTime } from 'luxon';
import { dayHours, pickupHours, pointTimeZone, type DayHours, type PickupHours } from '../../core/result/pickupHours.js';
import type { CarrierResult } from '../../core/result/index.js';
import { PointDirectory, withPointAddress } from '../../core/runner/pointDirectory.js';
import { cleanScalar, fetchBounded, parseJsonBytes, userAgentOf } from '../../core/transport/index.js';
import { UpstreamHttpError } from '../../core/errors/index.js';
import { isRecord, type JsonObject } from '../../core/types.js';

const PROVIDER = 'GLS ParcelShop directory';
/** The directory the map of GLS's tracking page opens a parcel's ParcelShop from. */
const SHOPS = 'https://api.gls-group.net/parcel-shop-management/v2/active-public-parcel-shops';
// The page gives it to every visitor, for that map.
const SHOPS_KEY = 'whoBpDxBe8W2whgx6DcNrSEdAXRc1I7s'; // gitleaks:allow
const MAX_BYTES = 200_000;
const WEEKDAYS = ['MON', 'TUE', 'WED', 'THU', 'FRI', 'SAT', 'SUN'];
/** The days a shop's holidays are told for: its ordinary week serves no longer. */
const CLOSURE_DAYS = 10;
const NAMES_HOURS = /öffnungszeit|opening|horaire|orari|openingstijd|åbningstid|\d[:.]\d{2}|\d ?uhr/i;

const records = (value: unknown): JsonObject[] => Array.isArray(value) ? value.filter(isRecord) : [];
const postcodeOf = (value: unknown) => cleanScalar(value, 16).replace(/[^A-Za-z0-9]/g, '').toUpperCase();
const dayOf = (value: unknown) => /^\d{4}-\d{2}-\d{2}/.exec(cleanScalar(value, 40))?.[0];

/**
 * The key of the ParcelShop the tracking page prints for a parcel, `GLS_DE/2760000000`, as its map composes it. Swiss
 * shops are a partner's, which only the full id names.
 */
export function glsShopKey(parcel: JsonObject): string | null {
  const shop = isRecord(parcel.parcelShop) ? parcel.parcelShop : {};
  const full = /^([A-Z]{2,5}_[A-Z]{2})-([A-Z0-9]{4,16})$/.exec(cleanScalar(shop.fullPsID, 40));
  if (full) return `${full[1]}/${full[2]}`;
  const area = isRecord(shop.address) && isRecord(shop.address.postalArea) ? shop.address.postalArea : {};
  const country = cleanScalar(area.countryCode, 4);
  const id = cleanScalar(shop.psID, 20);
  return /^[A-Z]{2}$/.test(country) && /^[A-Z0-9]{4,16}$/.test(id) ? `GLS_${country}/${id}` : null;
}

/**
 * When the ParcelShop of the directory's answer is open: its spans by weekday, a day without any closed, and its
 * holidays. Nothing for another shop than the one asked, one GLS lists without a counter (`KEEPER`), whose hours the
 * page hides, or one that is closed for the week to come or under maintenance.
 */
export function glsShopHours(shop: unknown, key: string, postcode: string, readAt = Date.now()): PickupHours | null {
  if (!isRecord(shop) || `${cleanScalar(shop.partnerId, 20)}/${cleanScalar(shop.parcelShopId, 20)}` !== key || shop.type === 'KEEPER') return null;
  const address = isRecord(shop.address) ? shop.address : {};
  const zone = pointTimeZone(address.countryCode, address.zipCode);
  const opened = records(shop.openingDays);
  if (!zone || !opened.length || !postcode || postcodeOf(address.zipCode) !== postcode) return null;
  // A day that is named twice, or in another way, leaves the whole week in doubt.
  if (opened.some((day, index) => !WEEKDAYS.includes(String(day.weekday)) || opened.findIndex((other) => other.weekday === day.weekday) !== index)) return null;
  const now = DateTime.fromMillis(readAt, { zone });
  const ahead = Array.from({ length: CLOSURE_DAYS }, (_, day) => now.plus({ days: day }).toISODate()!);
  const under = dayOf(shop.inMaintenanceFrom);
  if (shop.inMaintenanceFrom && (!under || (under <= ahead.at(-1)! && (dayOf(shop.inMaintenanceTo) ?? '9999') >= ahead[0]!))) return null;
  const days: Record<string, DayHours> = {};
  for (const holiday of records(shop.vacations)) {
    const from = dayOf(holiday.startDate);
    const until = holiday.endDate ? dayOf(holiday.endDate) : '9999';
    if (!from || !until) return null;
    for (const day of ahead) if (day >= from && day <= until) days[day] = [];
  }
  const week = WEEKDAYS.map((weekday) => {
    const day = opened.find((entry) => entry.weekday === weekday);
    return day && !Array.isArray(day.hours) ? null : dayHours(records(day?.hours).map((span) => [span.openingTime, span.closingTime] as const));
  });
  // A locker that is open day and night by its week, in a building whose own hours its note points to.
  if (week.some((day) => day?.[0]?.join() === '00:00,24:00') && NAMES_HOURS.test(cleanScalar(address.additionalInfo, 500))) return null;
  const open = (day: string) => !days[day] && week[DateTime.fromISO(day).weekday - 1]?.length !== 0;
  if (!ahead.slice(0, 7).some(open)) return null;
  return pickupHours({ time_zone: zone, read_at: now.toUTC().toISO(), week, days });
}

/** The hours of the ParcelShop a parcel waits at, from GLS's directory by the shop's own id. */
export class GLSShopDirectory {
  private readonly shops = new PointDirectory(async ({ timeoutMs, signal }, shop): Promise<PickupHours | null> => {
    const [key = '', postcode = ''] = shop.split(' ');
    const { response, bytes } = await fetchBounded(`${SHOPS}/${key}`, {
      signal, headers: { Accept: 'application/json', apikey: SHOPS_KEY, 'User-Agent': userAgentOf(this.userAgent) },
    }, { provider: PROVIDER, timeoutMs, maxBytes: MAX_BYTES, allowHttpError: true, fetcher: this.fetcher });
    // A shop GLS has since closed.
    if (response.status === 404) return null;
    if (!response.ok) throw new UpstreamHttpError(PROVIDER, response.status);
    return glsShopHours(parseJsonBytes(bytes, PROVIDER), key, postcode);
  });

  constructor(private readonly fetcher?: typeof fetch, private readonly userAgent?: string) {}

  /** The result with the hours of the ParcelShop that `parcel`, the detail it was read from, prints. */
  async withHours(result: CarrierResult, parcel: JsonObject, limits: { leftMs: number; signal?: AbortSignal }): Promise<CarrierResult> {
    const key = glsShopKey(parcel);
    const address = isRecord(parcel.parcelShop) && isRecord(parcel.parcelShop.address) ? parcel.parcelShop.address : {};
    const postcode = postcodeOf(isRecord(address.postalArea) ? address.postalArea.postalCodeDisplay : '');
    // Without the shop's own name the point is a scan's.
    if (!key || !postcode || !cleanScalar(address.name1, 120)) return result;
    let hours: PickupHours | null | undefined;
    const placed = await withPointAddress(result, limits, async (_point, request) => {
      hours = await this.shops.read(request, `${key} ${postcode}`);
      return null;
    });
    return hours ? { ...placed, pickup_hours: hours } : placed;
  }
}
