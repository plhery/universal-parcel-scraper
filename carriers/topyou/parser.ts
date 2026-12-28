import { DateTime } from 'luxon';
import { normalizeTrackingNumber } from '../../core/detection/index.js';
import { IndeterminateError, InvalidInputError, NoHistoryError, NotFoundError, SchemaError } from '../../core/errors/index.js';
import type { CarrierEvent, CarrierResult } from '../../core/result/index.js';
import { onlyPlanned, withoutPlanned } from '../../core/result/written.js';
import { languageStageStatus, type Stage } from '../../core/status/index.js';
import { readReturnLeg } from '../../core/status/returnLeg.js';
import { countryCode, explicitOffsetTime } from '../../core/time/index.js';
import { clean, cleanScalar } from '../../core/transport/index.js';
import { isRecord } from '../../core/types.js';
import { alpha3Country } from '../../places/alpha3.js';
import { imileRelayDepot, isRelayed, isRelayedDelivery, lastmileNumber, readAttemptEnds, shownWording, startsCttReturn, timedDelivery, topyouStage, withoutLastmile } from './status.js';

export const PROVIDER = 'TopYou';
// A long history is a few kilobytes.
export const TOPYOU_MAX_BYTES = 256 * 1024;
// The waybills TopYou issues: TYZR, a letter, ten digits and YQ.
const NUMBER = /^TYZ[A-Z]{2}\d{10}YQ$/;
const CLOCK = /^(\d{4})\/(\d{2})\/(\d{2}) (\d{2}:\d{2}:\d{2})$/;
const OFFSET = /^[+-]\d{2}:\d{2}$/;
const MAX_ROWS = 500;
const MAX_EVENTS = 100;

/** A TopYou waybill in upper case, as its tracker matches it; anything else is not one it issues. */
export function normalizeTopyouNumber(raw: string): string {
  const number = raw.length <= 64 ? normalizeTrackingNumber(raw).toUpperCase() : '';
  if (!NUMBER.test(number)) throw new InvalidInputError(PROVIDER, 'TopYou waybills are TYZ, two letters, ten digits and YQ');
  return number;
}

/** An optional text field; anything but a string is a changed reply. */
function text(row: Record<string, unknown>, key: string, maxLength = 300): string {
  const value = row[key];
  if (value === null || value === undefined) return '';
  if (typeof value !== 'string') throw new SchemaError(PROVIDER, `TopYou returned an invalid ${key}`);
  return clean(value, maxLength);
}

// The offset TopYou states for its own scans, on China's clock.
const OWN_OFFSET = '+08:00';
// TopYou's own lines that come at times without an offset, on China's clock all the same. Its end of
// the destination's clearance, read on the destination's, fell after TopYou's hand-over to the
// delivery carrier that follows it, or after the lookup that first found it. Its post line's airline
// legs and clearances, which it states +08:00 on other waybills, come without an offset on some: read
// on the destination's clock, the arrival in the destination country came six hours after the lookup
// that found it, and 17TRACK's copies have the instants of their digits on China's.
// Its import clearance read on Oslo's clock came seven hours after 17TRACK's copy. Its arrival in the
// destination country and the cargo terminal's notice after it, which follow scans stated +08:00, came
// five and six hours after the lookups that found them when read on Germany's clock. So did its import
// clearance and release, its clearance warehouse's exit and its cargo handling's end on lines into Germany,
// which Ship24's copies have at the instants of their digits on China's.
const OWN_WITHOUT_OFFSET = new RegExp(`^(?:${[
  'shipment completed the customs clearance process at destination',
  'airline arrived at (?:destination|transit) country(?: or district)?', 'airline departed from transit or district country',
  '(?:export|import) clearance success', 'arrive at destination country', 'arrived in destination country/region',
  'the destination port cargo terminal notifies the delivery', 'parcel in transit',
  'import customs clearance and customs release', 'customs clearance warehouse (?:entry|outbound)',
  'cargo handling completed, awaiting final delivery',
].join('|')})\\.?$`, 'i');
const OWN_ZONE = 'Asia/Shanghai';
// TopYou's own rows for the hand-over to the delivery carrier and for the delivery, written from that carrier's scans.
// Stated +08:00, each that had the delivery carrier's scan of the same step beside it, GOFO's in France and the
// Netherlands or Ecoscooting's, came eight hours before that scan to the second; none matched it at China's clock.
const UTC_MILESTONE = /^shipment (?:is out for delivery|delivered to customer)$/i;

/**
 * A scan's clock. TopYou's own scans state +08:00. The delivery carrier's
 * come either as a wall clock without an offset, which their place dates
 * (USPS's), or on a UTC wall clock under another offset: GOFO's scans in
 * France and Italy, stated +01:00, came an hour before GOFO's own instants
 * for them, and iMile's in Germany and GOFO's in the Netherlands, stated
 * +08:00 like TopYou's own, eight hours before iMile's and GOFO's, as did
 * CTT Express's in Spain. DHL's in Germany, La Poste's and GOFO's in Italy
 * stated +08:00 match those carriers'
 * own instants read as UTC too, and Cainiao's in Spain and SpeedX's in the United States their own to the second. So a scan relayed from any of them is read as
 * UTC whatever it states, and so is TopYou's own hand-over to the delivery
 * carrier and its delivery. The delivery carrier's "Delivered ." is on a UTC
 * wall clock without an offset as well: DHL's own came at that instant.
 */
function scanClock(row: Record<string, unknown>, description: string, utcWall: boolean): Pick<CarrierEvent, 'time' | 'local_time' | 'time_zone' | 'time_zone_basis'> {
  const match = CLOCK.exec(text(row, 'changeDate', 32));
  const zone = text(row, 'timeZone', 8);
  const local = match ? `${match[1]}-${match[2]}-${match[3]}T${match[4]}` : '';
  // Parsing in UTC checks the calendar digits only; Luxon rolls 24:00 over, so only a clock that reads back unchanged is kept.
  const parsed = DateTime.fromISO(local, { zone: 'UTC' });
  if (!match || !parsed.isValid || parsed.toFormat("yyyy-MM-dd'T'HH:mm:ss") !== local || (zone && !OFFSET.test(zone))) {
    throw new SchemaError(PROVIDER, 'TopYou returned an invalid scan time');
  }
  const delivery = isRelayedDelivery(description);
  if (!zone && !delivery && !OWN_WITHOUT_OFFSET.test(description)) return { local_time: local };
  const own = zone ? zone === OWN_OFFSET && !utcWall : !delivery;
  const instant = explicitOffsetTime(`${local}${own ? OWN_OFFSET : '+00:00'}`);
  if (!instant) throw new SchemaError(PROVIDER, 'TopYou returned an invalid scan time');
  // An instant deduced for an own line without an offset says which clock read it.
  return zone || delivery ? { time: instant.iso } : { time: instant.iso, local_time: local, time_zone: OWN_ZONE, time_zone_basis: 'carrier' };
}

// A country's three-letter code, which TopYou writes after its name ("France,FRA") or alone ("PRT").
const ALPHA3 = /^[A-Z]{3}$/;

/** A country TopYou names by its name, its two-letter code or its three-letter one. */
const namedCountry = (value: string): string | null => countryCode(value) ?? (ALPHA3.test(value) ? alpha3Country(value) : null);

/**
 * A scan's place. TopYou's own scans name the destination country, the
 * origin airport's included, so a place that is only countries is left out
 * of them; the delivery carrier's scans keep theirs.
 */
function place(row: Record<string, unknown>, own: boolean): string {
  const location = text(row, 'location', 120);
  const parts = location.split(',').map((part) => part.trim());
  const country = own ? namedCountry(parts[0]!) : null;
  if (country && parts.every(part => namedCountry(part) === country)) return '';
  return location;
}

// The delivery carrier's town in the United States, "Exampletown, OH 43001", which SpeedX's scans name; TopYou's own name countries alone.
const US_TOWN = /, [A-Z]{2} \d{5}(?:-\d{4})?$/;

// A closing preposition whose place the tracker left empty, as "Departed from customs of ".
const DANGLING = /\s+(?:of|to|in|at|from)$/i;

function projectRow(row: Record<string, unknown>): { key: string; clock: string; event: CarrierEvent } {
  const description = withoutLastmile(text(row, 'record')).replace(DANGLING, '');
  if (!description) throw new SchemaError(PROVIDER, 'TopYou returned a scan without wording');
  const code = cleanScalar(row.status, 8);
  const relayed = isRelayed(description) || US_TOWN.test(text(row, 'location', 120));
  const clock = scanClock(row, description, relayed || UTC_MILESTONE.test(description));
  // TopYou's own scans state China's offset; the delivery carriers' relayed scans state another or the same.
  const location = place(row, text(row, 'timeZone', 8) === OWN_OFFSET && !relayed) || imileRelayDepot(description);
  const staged = topyouStage(code, description);
  const shown = shownWording(description);
  const event: CarrierEvent = {
    ...clock,
    ...(location ? { location } : {}),
    description: shown,
    ...(shown !== description ? { original_description: description } : {}),
    ...(code ? { provider_code: code } : {}),
    ...(staged ? { stage: staged.stage, stage_source: staged.source } : {}),
  };
  const raw = text(row, 'changeDate', 32);
  return { key: JSON.stringify([raw, text(row, 'timeZone', 8), code, description, location]), clock: raw, event };
}

/** The tracker's summary of a parcel whose journey ended, which it shows over the scans. */
function summaryStage(track: Record<string, unknown>): Stage | undefined {
  const status = cleanScalar(track.status, 8);
  if (status === '30') return 'delivered';
  if (status === '40') return 'returned';
  return undefined;
}

/** The weight TopYou charged, in kilograms. */
function weight(track: Record<string, unknown>): number | undefined {
  const value = Number(cleanScalar(track.weight, 16));
  return Number.isFinite(value) && value > 0 && value < 1000 ? value : undefined;
}

/** The tracker's envelope without an answer, which it sends after about four seconds of looking. */
export class UnfinishedLookupError extends IndeterminateError {}

/**
 * The reply of the tracker's `/order/track` for one waybill. A number it does
 * not know comes back with no scans and no destination, which the page shows
 * as not found; an order with a destination and no scans is announced only.
 * The tracker echoes the number asked, so the entry must name it.
 */
export function parseTopyou(payload: unknown, raw: string): CarrierResult {
  const number = normalizeTopyouNumber(raw);
  if (!isRecord(payload) || !isRecord(payload.data)) throw new SchemaError(PROVIDER, 'TopYou returned an invalid envelope');
  if (payload.success !== true || payload.data.success !== 'true') throw new UnfinishedLookupError(PROVIDER, 'TopYou did not complete the lookup');
  const tracks = payload.data.tracks;
  if (!Array.isArray(tracks) || !tracks.length || !tracks.every(isRecord)) throw new SchemaError(PROVIDER, 'TopYou returned invalid tracks');
  const track = tracks.find((entry) => text(entry, 'trackNumber', 64).toUpperCase() === number);
  if (!track) throw new IndeterminateError(PROVIDER, 'TopYou answered for another shipment');
  const rows = track.trackInfo ?? [];
  if (!Array.isArray(rows)) throw new SchemaError(PROVIDER, 'TopYou returned a shipment with invalid scans');
  if (rows.length > MAX_ROWS) throw new SchemaError(PROVIDER, 'TopYou returned an oversized history');
  const destination = text(track, 'dCountry', 80);
  // The page's "暂无轨迹信息" (no tracking information yet).
  if (track.success === 'false') throw new NoHistoryError(PROVIDER);
  if (!rows.length) {
    // The page's "预上网" (announced) when the order has a destination, else "查询不到" (not found).
    if (destination) throw new NoHistoryError(PROVIDER, undefined, { reason: 'listed' });
    throw new NotFoundError(PROVIDER);
  }

  const seen = new Set<string>();
  const scans: ReturnType<typeof projectRow>[] = [];
  let lastmile: string | undefined;
  for (const row of rows) {
    if (!isRecord(row)) throw new SchemaError(PROVIDER, 'TopYou returned an invalid scan');
    lastmile ??= lastmileNumber(text(row, 'record'));
    const scan = projectRow(row);
    if (seen.has(scan.key)) continue;
    seen.add(scan.key);
    scans.push(scan);
  }
  // Newest first; the tracker lists them oldest first.
  if (scans[0]!.clock < scans.at(-1)!.clock) scans.reverse();

  // A delivery its timer wrote is a step of the plan, not the end the tracker's summary makes of it.
  const listed = scans.map((scan) => scan.event);
  const timed = timedDelivery(listed);
  const { scans: events, ahead } = withoutPlanned(listed, (event) => timed.includes(event));
  if (!events.length) throw onlyPlanned(PROVIDER, 'TopYou lists only a delivery its timer wrote', ahead!);
  readAttemptEnds(events);
  const back = readReturnLeg(events, (event) => startsCttReturn(event.description!));
  const newest = events[0]!;
  const scanned = events.find((event) => event.stage);
  // A delivery at the end of the way back is the sender's.
  const ended = ahead ? undefined : summaryStage(track);
  const summary = back && ended === 'delivered' ? 'returned' : ended;
  const stage = (summary ?? scanned?.stage) as Stage | undefined;
  const source = summary && summary !== scanned?.stage ? 'carrier_map' : scanned?.stage_source;
  const deliveredAt = stage === 'delivered' ? events.find((event) => event.stage === 'delivered')?.time : undefined;
  const country = namedCountry(destination);
  // The delivery carrier's number, else the one the first-mile warehouse's outbound scan names.
  const transfer = normalizeTrackingNumber(text(track, 'transferNo', 64)).toUpperCase() || lastmile || '';
  const kilograms = weight(track);
  return {
    status: stage ? languageStageStatus(stage) : 'unknown',
    ...(stage ? { current_stage: stage, current_stage_source: source ?? 'carrier_map' } : {}),
    last_status_text: newest.description!,
    last_update: newest.time ?? null,
    ...(newest.time ? {} : { last_update_local: newest.local_time }),
    ...(deliveredAt ? { delivered_at: deliveredAt } : {}),
    ...(kilograms ? { weight_kg: kilograms } : {}),
    ...(country ? { destination_country: country } : destination ? { destination_country_name: destination } : {}),
    // The number the delivery carrier tracks it by. TopYou's `carrierCode` names its own line,
    // not that carrier (a parcel USPS delivered came under "DHL Paket"), so it is not read.
    ...(/^[A-Z0-9]{4,40}$/.test(transfer) && transfer !== number ? { delivery_tracking_number: transfer } : {}),
    events: events.slice(0, MAX_EVENTS),
    ...(events.length > MAX_EVENTS ? { history_truncated: true } : {}),
    ...(ahead ?? {}),
  };
}
