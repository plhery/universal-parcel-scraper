import { carrierIdFromPartner } from '../../core/catalog/hints.js';
import { normalizeTrackingNumber } from '../../core/detection/index.js';
import { USPS_ROUTING_BARCODE, uspsPackageIdentifier } from '../../core/detection/usps.js';
import { ChallengeError, IndeterminateError, InvalidInputError, NoHistoryError, NotFoundError, RateLimitedError, SchemaError } from '../../core/errors/index.js';
import type { CarrierEvent, CarrierResult } from '../../core/result/index.js';
import { languageStageStatus } from '../../core/status/index.js';
import { clean } from '../../core/transport/text.js';
import { isRecord } from '../../core/types.js';
import type { CarrierId } from '../../generated/catalog.js';
import { locatePlace } from '../../places/index.js';
import { ecmsExpressStage } from './status.js';

export const PROVIDER = 'ECMS Express';
export const ECMS_MAX_BYTES = 1_000_000;
const MANIFESTS = new Set(['EVENT_101', 'EVENT_104']);

export function normalizeEcmsExpressNumber(raw: string): string {
  const number = raw.length <= 64 ? normalizeTrackingNumber(raw) : '';
  if (!/^(?:EC|ES|AP|AX)(?:[A-Z]{3}\d{11}|[A-Z]{4}\d{10}|[A-Z]{5}\d{9})$/.test(number)) {
    throw new InvalidInputError(PROVIDER, 'ECMS Express requires a supported sixteen-character parcel reference');
  }
  return number;
}

export function isEcmsVerificationFailure(payload: unknown): boolean {
  return isRecord(payload) && payload.status === 500 && payload.message === 'verify failure';
}

function text(row: Record<string, unknown>, field: string, max = 300): string {
  const value = row[field];
  if (value == null) return '';
  if (typeof value !== 'string' || value.length > max) throw new SchemaError(PROVIDER, 'ECMS returned an invalid scan field');
  return clean(value, max);
}

function identity(row: Record<string, unknown>, number: string): void {
  if (typeof row.trackingId !== 'string' || row.trackingId.trim().toUpperCase() !== number) {
    throw new IndeterminateError(PROVIDER, 'ECMS answered for another parcel');
  }
}

// SpeedX's, MICOM's and MBS's relayed scans state offset zero and give the instant: MBS's arrival notice at Zurich
// falls on the minute the terminal's own scan states with +01:00. Every other partner's feed that states zero writes
// its facility's wall clock: read as the instant, Canada Post's scans fall five hours early and DPD Switzerland's an
// hour late.
const INSTANT_FEED = /^dc_(?:pn_)?(?:speedx|micom|mbs)\b/i;

// The partners `vendorConfig` names in their own way, and those only a scan's `source` names.
const VENDORS: Readonly<Record<string, CarrierId>> = { cpc: 'canada-post', 'ups mi': 'ups' };
const FEEDS: Readonly<Record<string, CarrierId>> = { 'dc_pn_lotte delivery': 'lotte-global', 'dc_pn_dpd-ch': 'dpd' };

/**
 * The delivering carrier and its number, which ECMS's own page shows beside the scan `ytoTracking` repeats.
 * "ACS" is Taiwan's delivery company there, which has no adapter; the catalog's ACS is the Greek one.
 */
function lastMile(shipment: Record<string, unknown>, scans: readonly unknown[], number: string, destination: string): Pick<CarrierResult, 'delivery_carrier' | 'delivery_tracking_number'> {
  const relayed = scans.filter((row): row is Record<string, unknown> => isRecord(row) && /^dc_/i.test(text(row, 'source')));
  const marked = isRecord(shipment.ytoTracking) ? [shipment.ytoTracking] : relayed;
  const vendor = isRecord(shipment.vendorConfig) && typeof shipment.vendorConfig.name === 'string' ? shipment.vendorConfig.name.trim() : '';
  const partner = VENDORS[vendor.toLowerCase()] ?? marked.map(row => FEEDS[text(row, 'source').toLowerCase()]).find(Boolean)
    ?? (vendor && !(destination === 'TW' && /^acs$/i.test(vendor)) ? carrierIdFromPartner(vendor) : undefined);
  if (!partner || partner === 'ecms-express') return {};
  const references = [...new Set(marked.map(row => row.orderCode))];
  const written = references.length === 1 && typeof references[0] === 'string' ? references[0].trim() : '';
  // UPS Mail Innovations's barcode comes with the recipient's ZIP code in front.
  const reference = USPS_ROUTING_BARCODE.test(written) ? uspsPackageIdentifier(written) ?? '' : written;
  return { delivery_carrier: partner,
    ...(/^[A-Z0-9]{4,40}$/.test(reference) && reference !== number ? { delivery_tracking_number: reference } : {}) };
}

// DPD Switzerland's "At parcel delivery centre." reaches ECMS's page as "Shipment is out for delivery.", hours before the round.
const AT_DEPOT = /^At parcel delivery centre\.?$/i;
// SpeedX's own words name where the parcel was left, "Delivered. Position: Front door"; ECMS's event does not.
const LEFT_AT = /^Delivered\. Position: (\S.*)$/i;
// The partner's words for a round in Taiwan name the person on it: "派件中 派件人:<name>".
const COURIER = /^派件中\s*派件人\s*[:：]\s*([^\d，,；;：:()（）]{1,40})$/u;
// The manifest names the shop whose parcel ECMS expects: "Amazon的发货预报已收到，正在等待货物到达我们的始发站仓库".
const ANNOUNCED_BY = /^(\S(?:.{0,58}\S)?)的发货预报已收到/;

function scan(row: unknown, number: string, destination: string): CarrierEvent {
  if (!isRecord(row)) throw new SchemaError(PROVIDER, 'ECMS returned an invalid scan');
  identity(row, number);
  const code = text(row, 'eventCode', 40), own = row.customDescription;
  const told = typeof own === 'string' && ((code === 'EVENT_302' && AT_DEPOT.test(own.trim())) || (code === 'EVENT_301' && LEFT_AT.test(own.trim())));
  const description = (told ? '' : text(row, 'eventDescription')) || text(row, 'customDescription');
  if (!code || !description) throw new SchemaError(PROVIDER, 'ECMS returned no scan status');
  const clock = row.operatorTime;
  if (typeof clock !== 'number' || !Number.isSafeInteger(clock) || clock < 946684800000 || clock > 4102444800000) {
    throw new SchemaError(PROVIDER, 'ECMS returned an invalid scan clock');
  }
  // The portal renders UTC components of this value as the facility's wall clock.
  const local = new Date(clock).toISOString().slice(0, 19);
  const stated = row.timeZone;
  if (stated != null && (typeof stated !== 'number' || !Number.isFinite(stated) || Math.abs(stated) > 14 || !Number.isInteger(stated * 60))) {
    throw new SchemaError(PROVIDER, 'ECMS returned an invalid scan offset');
  }
  // ECMS names a country in full; a delivery partner's row gives the destination's bare code, even after a town
  // it passes abroad ("Almere, BG"). Then the code says where the parcel goes, not where the town is.
  const town = text(row, 'cityEnName', 100), country = text(row, 'countryEnName', 100), province = text(row, 'provinceEnName', 100);
  const abroad = town && /^[A-Z]{2}$/.test(country) && country === destination
    && locatePlace(`${town}, ${country}`)?.precision !== 'city' && (locatePlace(town)?.country ?? country) !== country;
  // The sender's manifest is data reaching ECMS's station, not a scan: the parcel has not been there.
  // Narita's prefecture comes as "CK", which is none of Japan's codes and hides the airport from the map.
  const location = MANIFESTS.has(code) ? ''
    : [...new Set([town, province === 'CK' && country === 'JP' ? '' : province, abroad ? '' : country].filter(Boolean))].join(', ');
  // A wall-clock feed's zero is no offset: its scans keep their wall clock alone, which their place dates.
  // Nor is the -5 it states in Mexico, whose capital is at -6 all year: read there, a flight lands an hour before
  // iMile's scan of the same landing, and a station takes the parcel in before customs released it.
  const placed = (stated === 0 && !INSTANT_FEED.test(text(row, 'source'))) || (stated === -5 && locatePlace(location)?.country === 'MX');
  const offset = placed ? undefined : stated;
  // Zero gives the instant itself, in UTC: read in their place, those scans would fall after ECMS
  // recorded them. They have no wall clock of their own here.
  // Preserve nonzero stated offsets, including fixed standard offsets in summer, without replacing
  // them with DST.
  const minutes = typeof offset === 'number' ? Math.abs(offset * 60) : 0;
  const time = typeof offset !== 'number' ? undefined : offset === 0 ? `${local}Z`
    : `${local}${offset < 0 ? '-' : '+'}${String(Math.floor(minutes / 60)).padStart(2, '0')}:${String(minutes % 60).padStart(2, '0')}`;
  const classified = ecmsExpressStage(code, description);
  // A flight row can give the flight's day alone, at midnight sharp, recorded hours later: a day, not a clock.
  const flightDay = code === 'EVENT_313' || code === 'EVENT_314';
  const clocked = flightDay && clock % 86_400_000 === 0 ? { local_time: local.slice(0, 10) }
    : { ...(offset === 0 ? {} : { local_time: local }), ...(time ? { time } : {}) };
  return { ...clocked, description, provider_code: code,
    ...(location ? { location } : {}), ...(classified ? { stage: classified.stage, stage_source: classified.source } : {}) };
}

/** The shop the manifest names, when it names one. */
function shop(scans: readonly unknown[]): string {
  return scans.map((row) => isRecord(row) && MANIFESTS.has(clean(row.eventCode, 40)) ? ANNOUNCED_BY.exec(clean(row.customDescription, 300))?.[1] : undefined).find(Boolean) ?? '';
}

/** What the partners' own words say of the round: who is on it, from the newest scan that names them, and where the parcel was left. */
function round(scans: readonly unknown[], delivered: boolean): Pick<CarrierResult, 'courier_name' | 'delivery_note'> {
  const told = (code: string, pattern: RegExp) => scans
    .map((row) => isRecord(row) && row.eventCode === code ? pattern.exec(clean(row.customDescription, 300))?.[1]?.trim() : undefined).find(Boolean);
  const courier = told('EVENT_302', COURIER), place = delivered ? told('EVENT_301', LEFT_AT) : undefined;
  return { ...(courier ? { courier_name: courier } : {}), ...(place ? { delivery_note: place } : {}) };
}

export function parseEcmsExpress(payload: unknown, raw: string): CarrierResult {
  const number = normalizeEcmsExpressNumber(raw);
  if (!isRecord(payload) || typeof payload.status !== 'number') throw new SchemaError(PROVIDER, 'ECMS returned an invalid envelope');
  if (payload.status === 429) throw new RateLimitedError(PROVIDER);
  if (isEcmsVerificationFailure(payload) || payload.status === 401 || payload.status === 403) throw new ChallengeError(PROVIDER, 'ECMS refused verification');
  if (payload.status !== 200) throw new IndeterminateError(PROVIDER, 'ECMS could not answer the lookup');
  if (!Array.isArray(payload.orderInfo) || !Array.isArray(payload.orderNumber)) throw new SchemaError(PROVIDER, 'ECMS returned an invalid shipment list');
  if (!payload.orderInfo.length && !payload.orderNumber.length) throw new NotFoundError(PROVIDER);
  if (payload.orderNumber.length !== 1 || typeof payload.orderNumber[0] !== 'string' || payload.orderNumber[0].trim().toUpperCase() !== number) {
    throw new IndeterminateError(PROVIDER, 'ECMS did not confirm the requested parcel');
  }
  if (payload.orderInfo.length !== 1 || !isRecord(payload.orderInfo[0])) throw new SchemaError(PROVIDER, 'ECMS returned no unique shipment');
  const shipment = payload.orderInfo[0];
  if (!isRecord(shipment.baseInfo)) throw new SchemaError(PROVIDER, 'ECMS returned no shipment summary');
  identity(shipment.baseInfo, number);
  if (!Array.isArray(shipment.infoList) || shipment.infoList.length > 500) throw new SchemaError(PROVIDER, 'ECMS returned an invalid history');
  if (!shipment.infoList.length) throw new NoHistoryError(PROVIDER);
  const destination = text(shipment, 'consigneeCountry', 80).toUpperCase();
  const events = shipment.infoList.map(row => scan(row, number, destination));
  const newest = scan(shipment.baseInfo, number, destination);
  const classified = ecmsExpressStage(newest.provider_code!, newest.description!);
  const sender = shop(shipment.infoList);
  return { status: classified ? languageStageStatus(classified.stage) : 'unknown',
    ...(classified ? { current_stage: classified.stage, current_stage_source: classified.source } : {}),
    provider_code: newest.provider_code!, last_status_text: newest.description!, last_update: newest.time ?? null,
    ...(newest.local_time ? { last_update_local: newest.local_time } : {}), expected_delivery: null, events: events.slice(0, 100),
    ...(events.length > 100 ? { history_truncated: true } : {}),
    ...(/^[A-Z]{2}$/.test(destination) ? { destination_country: destination } : {}),
    ...(sender ? { sender_name: sender } : {}), ...round(shipment.infoList, classified?.stage === 'delivered'), ...lastMile(shipment, shipment.infoList, number, destination) };
}
