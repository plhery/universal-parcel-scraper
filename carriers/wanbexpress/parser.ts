import { DateTime } from 'luxon';
import { carrierIdFromPartner } from '../../core/catalog/hints.js';
import { detectCarrierMatch, normalizeTrackingNumber } from '../../core/detection/index.js';
import { ChallengeError, IndeterminateError, InvalidInputError, NotFoundError, SchemaError } from '../../core/errors/index.js';
import type { CarrierEvent, CarrierResult } from '../../core/result/index.js';
import { listsNewestFirst } from '../../core/result/order.js';
import { classifyWording, languageStageStatus, type Stage } from '../../core/status/index.js';
import { readReturnLeg } from '../../core/status/returnLeg.js';
import { explicitOffsetTime, isoTime } from '../../core/time/index.js';
import { clean } from '../../core/transport/index.js';
import { repairMisreadUtf8 } from '../../core/transport/text.js';
import { isRecord } from '../../core/types.js';
import { linePaketPlace } from '../dhl/paket-rows.js';
import { readImileStationReturns } from '../imile/status.js';
import { jAndTAuMappedStage } from '../j-and-t-au/status.js';
import { RETURN_CODES, wanbStage } from './status.js';

export const PROVIDER = 'WanbExpress';
export const ORIGIN = 'https://tracking.wanbexpress.com';
export const API = `${ORIGIN}/TrackPoints/Track`;
/** The tracker's last-mile panel, which names the courier of a shipping service without verification. */
export const COURIER_API = `${ORIGIN}/Common/TrackLastMileCarrier`;
export const MAX_BYTES = 1_000_000;

const PARCEL_ID = /^WNB[A-Z]{2}\d{10}[A-Z]{2}$/;
/**
 * Cainiao Express's home-delivery numbers in France, the courier number WanbExpress relabels
 * a parcel with on its service there; its tracker finds the parcel under the whole number.
 */
const COURIER_NUMBER = /^(?:DO|CN)FR\d{13}HD$/;

/** WanbExpress's own parcel identifier, the only number recognition asks it about. */
export function normalizeWanbNumber(raw: string): string {
  const number = raw.length <= 64 ? normalizeTrackingNumber(raw) : '';
  if (!PARCEL_ID.test(number)) throw new InvalidInputError(PROVIDER, 'WanbExpress requires its WNB parcel identifier');
  return number;
}

/** A number a lookup takes: the parcel identifier, or the courier number of a parcel filed under WanbExpress. */
export function normalizeWanbLookup(raw: string): string {
  const number = raw.length <= 64 ? normalizeTrackingNumber(raw) : '';
  if (!PARCEL_ID.test(number) && !COURIER_NUMBER.test(number)) {
    throw new InvalidInputError(PROVIDER, 'WanbExpress takes its WNB parcel identifier or the courier number it relabelled the parcel with');
  }
  return number;
}

// A sentence of Hermes's own, which names it: its pre-advice, its forwarding note and its takeover at a depot.
const HERMES_SENTENCE = /\bHermes\b/;
// Posti's own sentences: "The item is in sorting…", "The item has a reservation at a Posti outlet…".
const POSTI_SENTENCE = /^The item /;

// The steps CTT Portugal takes on a parcel CTT Express hands it: its operations centre's receipt ("Delegación destino",
// at the second of CTT Portugal's own scan an hour later), a round, a failed attempt, a pickup point's availability and
// the delivery.
const PORTUGAL_LEG: ReadonlySet<string> = new Set(['LastMileWarehouseProcess', 'LastMileOutForDelivery', 'LastMileDeliveryTried', 'LastMileWaitForCollection', 'LastMileDelivered']);

/**
 * A scan's instant. Four couriers pass WanbExpress their scans on another clock than the row's,
 * and WanbExpress dates them as if that wall clock were the row's own zone, its `TimeZone`:
 * J&T Express Australia on J&T's China clock (UTC+8), so its copies come `TimeZone` − 8 hours
 * early (10 in Melbourne), and Hermes Germany and Posti on UTC, so their rows come `TimeZone` hours
 * early (1 in Germany, 2 in Finland), as Hermes's and Posti's own trackers and the second of WanbExpress's
 * processing that Hermes's pre-advice follows show. On a parcel whose courier number is J&T Australia's, a
 * partner's row in one of J&T's sentences is read back on the China clock, and on one whose
 * courier number is Hermes's, a partner's row without a code, or one WanbExpress codes whose
 * sentence names Hermes, as its takeover does, on UTC. So is a row in one of Posti's sentences on a parcel to
 * Finland whose courier number can be Posti's; it shows Finland's clock, whose offset tells an app that the row it
 * stored on UTC is the same scan. The partners' scans carry
 * seconds; the rows WanbExpress's agents enter, the flight, customs and handover rows in
 * Australia, are stamped to the whole minute, even the handover in J&T's pickup sentence, which
 * J&T's own reply does not list. Those, and every other row, keep the instant WanbExpress states.
 * GOFO passes its scans in the United States on Pacific time wherever they are, and WanbExpress dates them on Eastern
 * time: a scan in New Jersey comes three hours before the instant GOFO's own tracker gives it, and the label three
 * hours before the warehouse's receipt of the same second. On a parcel whose courier number is GOFO's there, a partner's
 * row dated on a US offset is read back on Pacific time, a label's on a whole minute too: the agents' rows are
 * WanbExpress's own.
 * On a parcel CTT Express takes to Portugal (`portugal`), CTT Portugal's steps keep the offset CTT Express gives them,
 * Madrid's on Lisbon's wall clock (`lisbonClock` in its parser): an hour early, and read back on Lisbon's.
 */
function scanTime(row: Record<string, unknown>, content: string, courier: string | undefined, portugal: boolean): string | undefined {
  const time = explicitOffsetTime(row.Time)?.iso;
  if (time && portugal && row.Source === 'Supplier' && PORTUGAL_LEG.has(String(row.Status))) {
    return isoTime(DateTime.fromISO(time).setZone('Europe/Madrid').toISO({ includeOffset: false, suppressMilliseconds: true }) ?? '', 'Europe/Lisbon')?.iso ?? time;
  }
  const zone = row.TimeZone;
  if (time && courier === 'gofo' && row.Source === 'Supplier' && typeof zone === 'number' && Number.isInteger(zone) && zone >= -10 && zone <= -4) {
    const wall = DateTime.fromISO(time, { zone: 'UTC' }).plus({ hours: zone }).toISO({ includeOffset: false, suppressMilliseconds: true });
    const pacific = isoTime(wall ?? '', 'America/Los_Angeles')?.iso;
    return (pacific && DateTime.fromISO(pacific).toUTC().toISO({ suppressMilliseconds: true })) || time;
  }
  const clock = courier === 'j-and-t-au' ? (jAndTAuMappedStage(content.replace(/[\s,.]+$/u, '')) ? 8 : null)
    : courier === 'hermes-de' && (!row.Status || HERMES_SENTENCE.test(content)) ? 0
      : courier === 'posti' && POSTI_SENTENCE.test(content) ? 0 : null;
  if (!time || clock === null || row.Source !== 'Supplier' || typeof zone !== 'number' || !Number.isInteger(zone) || zone === clock
    || zone < -12 || zone > 14) return time;
  const instant = DateTime.fromISO(time, { setZone: true });
  if (instant.second === 0 && instant.millisecond === 0) return time;
  return instant.plus({ hours: zone - clock }).setZone(courier === 'posti' ? 'Europe/Helsinki' : 'UTC').toISO({ suppressMilliseconds: true }) ?? undefined;
}

const CURRENT: Readonly<Record<string, Stage>> = { Delivered: 'delivered', InTransit: 'in_transit', OutForDelivery: 'out_for_delivery' };
// The stages of a parcel not handed on yet: its data, then the sorting centre's receipt.
const BEFORE_TRANSIT: ReadonlySet<string> = new Set(['registered', 'accepted']);

// The Italian last mile's return, filed under a failed delivery's code.
const SENDS_BACK = /^back to sender for reason: \S/i;

/**
 * A scan's place. The linehaul agent's departure names its role, the courier's label its system
 * ("SYSTEM"), and order data a partner relays before the parcel is handed over, such as the sender
 * still preparing it, names only a country, the destination's: none is where the parcel was.
 */
function wanbPlace(location: string, stage: Stage | null | undefined): string | undefined {
  const place = clean(repairMisreadUtf8(location), 300);
  if (!place || /^(?:linehaul agent|system)$/i.test(place) || (stage === 'registered' && /^[A-Z]{2}$/.test(place))) return undefined;
  return place;
}

export function parseWanb(payload: unknown, raw: string): CarrierResult {
  const number = normalizeWanbLookup(raw);
  if (!isRecord(payload) || typeof payload.Succeeded !== 'boolean') throw new SchemaError(PROVIDER, 'WanbExpress returned an invalid envelope');
  if (!payload.Succeeded) {
    const error = isRecord(payload.Error) ? payload.Error : {};
    if (error.Code === '0x110012') throw new ChallengeError(PROVIDER, 'WanbExpress requires session verification');
    throw new IndeterminateError(PROVIDER, 'WanbExpress did not complete tracking');
  }
  const data = payload.Data;
  if (!isRecord(data) || typeof data.TrackingNumber !== 'string' || data.TrackingNumber !== number) {
    throw new SchemaError(PROVIDER, 'WanbExpress returned a different parcel identifier');
  }
  if (!Array.isArray(data.TrackPoints) || data.TrackPoints.length > 1000) throw new SchemaError(PROVIDER, 'WanbExpress returned invalid scans');
  if (data.Match === 'Unknown' && !data.TrackPoints.length && data.Metadata === null && data.Status === null) throw new NotFoundError(PROVIDER);
  const metadata = isRecord(data.Metadata) ? data.Metadata : {};
  const courier = deliveryNumber(metadata, number);
  const detected = courier === undefined ? undefined : detectCarrierMatch(courier);
  const courierCarrier = detected?.carrier ?? undefined;
  const portugal = metadata.DestinationCountryCode === 'PT' && (detected?.candidates as string[] | undefined)?.includes('ctt-express') === true;
  // Posti's SSCC numbers have a shape other posts share.
  const relay = metadata.DestinationCountryCode === 'FI' && (detected?.candidates as string[] | undefined)?.includes('posti') ? 'posti' : courierCarrier;
  // A courier number binds only as the parcel's own courier number, whole; a reference stays inconclusive.
  // The tracker matches some parcels' WNB identifier as their reference id: matched whole, it is still WanbExpress's.
  const bound = PARCEL_ID.test(number) ? data.Match === 'ParcelId' || data.Match === 'ParcelReferenceId'
    : data.Match === 'ParcelTrackingNumber' && typeof metadata.TrackingNumber === 'string' && metadata.TrackingNumber.length <= 64
      && normalizeTrackingNumber(metadata.TrackingNumber) === number;
  if (!bound) throw new IndeterminateError(PROVIDER, 'WanbExpress matched a reference instead of the number asked');
  const events: CarrierEvent[] = data.TrackPoints.map((row) => {
    if (!isRecord(row) || typeof row.Content !== 'string' || !/[^\s,]/.test(row.Content) || typeof row.Time !== 'string'
      || !/(?:Z|[+-]\d{2}:\d{2})$/.test(row.Time)
      || (row.Status != null && typeof row.Status !== 'string') || (row.Location != null && typeof row.Location !== 'string')) {
      throw new SchemaError(PROVIDER, 'WanbExpress returned an invalid scan');
    }
    const code = typeof row.Status === 'string' ? row.Status : '';
    // A partner's text can arrive with its UTF-8 read as Latin-1, as DHL's German places do ("KÃ¶ln").
    // A partner's line can end with the empty field joined to it ("on its way to you today,null").
    const content = repairMisreadUtf8(row.Content).replace(/\s*,(?:null)?\s*$/, '');
    const time = scanTime(row, content, relay, portugal);
    if (!time) throw new SchemaError(PROVIDER, 'WanbExpress returned an invalid scan clock');
    const mapped = wanbStage(code || null, content);
    const wording = mapped === undefined ? classifyWording(content) : null;
    const location = row.Location ? linePaketPlace(content, wanbPlace(row.Location, mapped ?? wording?.stage) ?? '') : '';
    return { description: clean(content, 1000), time,
      ...(location ? { location } : {}),
      ...(code ? { provider_code: code.slice(0, 100) } : {}),
      ...(mapped ? { stage: mapped, stage_source: 'carrier' as const } : wording?.stage ? { stage: wording.stage, stage_source: wording.source } : {}),
      ...(mapped === 'exception' && RETURN_CODES.has(code) && code !== 'LastMileReadyReturn' ? { return_state: 'under_way' as const } : {}) };
  });
  // Scans come oldest first; reversed, those at one instant keep their order newest first.
  if (listsNewestFirst(events) === false) events.reverse();
  events.sort((a, b) => Date.parse(b.time!) - Date.parse(a.time!));
  if (!events.length) throw new IndeterminateError(PROVIDER, 'WanbExpress returned no scans');
  readImileStationReturns(events);
  // The Italian last mile's scans keep their own codes on the way back.
  const back = readReturnLeg(events, (event) => RETURN_CODES.has(event.provider_code ?? '') || SENDS_BACK.test(event.description ?? ''));
  if (data.Status != null && typeof data.Status !== 'string') throw new SchemaError(PROVIDER, 'WanbExpress returned an invalid status');
  const current = events.find(event => event.stage);
  const summary = typeof data.Status === 'string' && Object.hasOwn(CURRENT, data.Status) ? CURRENT[data.Status] : undefined;
  // The summary calls a parcel in transit from the sorting centre's receipt, its acceptance: until a scan moves it
  // further, the newest scan's stage stands.
  const mapped = summary === 'in_transit' && current && events.every(event => !event.stage || BEFORE_TRANSIT.has(event.stage))
    ? undefined : summary;
  // The summary does not say whose way it is: on the way back, the newest scan's stage stands.
  const decided = back && current ? undefined : mapped;
  const stage = decided ?? (current?.stage as Stage | undefined);
  const address = typeof metadata.ShippingAddress === 'string' ? clean(repairMisreadUtf8(metadata.ShippingAddress), 300) : '';
  const country = (key: string) => typeof metadata[key] === 'string' && /^[A-Z]{2}$/.test(metadata[key]) ? metadata[key] : undefined;
  return { status: stage ? languageStageStatus(stage) : 'unknown', current_stage: stage,
    current_stage_source: decided ? 'carrier' : current?.stage_source, events: events.slice(0, 100),
    last_status_text: events[0]!.description, last_update: events[0]!.time,
    ...(events.length > 100 ? { history_truncated: true } : {}),
    ...(country('OriginCountryCode') ? { origin_country: country('OriginCountryCode') } : {}),
    ...(country('DestinationCountryCode') ? { destination_country: country('DestinationCountryCode') } : {}),
    ...(address ? { receiver_address: address } : {}), ...(courier ? { delivery_tracking_number: courier } : {}) };
}

/** The courier's number, which the tracker shows as `TrackingNo` once WanbExpress has relabelled the parcel. */
function deliveryNumber(metadata: Record<string, unknown>, number: string): string | undefined {
  const value = typeof metadata.TrackingNumber === 'string' && metadata.TrackingNumber.length <= 64 ? normalizeTrackingNumber(metadata.TrackingNumber) : '';
  return /^[A-Z0-9]{4,40}$/.test(value) && value !== number ? value : undefined;
}

/** The shipping service a found parcel travels under, which selects its courier; only with a courier's number. */
export function wanbShippingService(payload: unknown): string | undefined {
  const data = isRecord(payload) && isRecord(payload.Data) ? payload.Data : {};
  const metadata = isRecord(data.Metadata) ? data.Metadata : {};
  const service = metadata.ShippingServiceId;
  return typeof service === 'string' && /^[A-Za-z0-9_-]{1,64}$/.test(service) ? service : undefined;
}

/**
 * The courier's number the last-mile panel is asked about: the one the reply shows, or the
 * asked number when it is the courier's, as for a parcel looked up by its Cainiao Express number.
 */
export function wanbCourierNumber(result: CarrierResult, number: string): string | undefined {
  return result.delivery_tracking_number ?? (COURIER_NUMBER.test(number) ? number : undefined);
}

/**
 * The courier the last-mile panel names. The catalog must know its name or site, and that
 * carrier's detection must offer the courier's number. The panel names Cainiao Express's
 * network in France "Cainiao France", which delivers the home-delivery numbers that are its own.
 */
export function withWanbCourier(result: CarrierResult, payload: unknown, number = ''): CarrierResult {
  const data = isRecord(payload) && payload.Succeeded === true && isRecord(payload.Data) ? payload.Data : {};
  const reference = wanbCourierNumber(result, number);
  const name = typeof data.Name === 'string' ? clean(data.Name, 80) : '';
  if (!reference || !name) return result;
  const partner = COURIER_NUMBER.test(reference) && /^cainiao france$/i.test(name) ? 'aliexpress'
    : carrierIdFromPartner(name, typeof data.OfficialWebSite === 'string' ? data.OfficialWebSite.slice(0, 300) : '');
  return partner && partner !== 'wanbexpress' && (detectCarrierMatch(reference).candidates as string[]).includes(partner)
    ? { ...result, delivery_carrier: partner } : result;
}
