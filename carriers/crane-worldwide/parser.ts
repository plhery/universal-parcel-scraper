/**
 * Crane Worldwide's public tracker at cview.craneww.com. Its page asks `cview-api.craneww.com/api/v1/Tracking/Shipments`
 * for the number (`trackingNumber`, `page`), which answers the number back, a count (`totalCount`) and the shipments it
 * matched (`shipments`: `id`, `shipmentNumber`, the service and the origin and destination towns); then it asks
 * `Shipments/<id>` for one, which answers the shipment's status, route, dates, cargo and milestones (`milestones`:
 * `description`, `code`, `estimatedDate`, `actualDate`, `remarks`, `location`). A milestone with an actual date has
 * happened; one with only an estimated date is still to come.
 *
 * Milestones carry ISO times with the offset Crane gives them. The summary's `dates` do not: they give a delivery the
 * milestone records at 13:25 −06:00 as 13:25 +00:00, so only the day of the estimated delivery is read there.
 */
import { ChallengeError, IndeterminateError, InvalidInputError, NoHistoryError, NotFoundError, SchemaError } from '../../core/errors/index.js';
import type { CarrierEvent, CarrierResult } from '../../core/result/index.js';
import { leadingScan } from '../../core/result/unstaged.js';
import { classifyWording, languageStageStatus, type Stage } from '../../core/status/index.js';
import { calendarDay, countryCode } from '../../core/time/index.js';
import { clean } from '../../core/transport/text.js';
import { isRecord } from '../../core/types.js';
import { craneMilestoneStage, statusMap } from './status.js';

export const PROVIDER = 'Crane Worldwide';
// A shipment's reply is a few kilobytes; a search's page lists ten.
export const CRANE_MAX_BYTES = 512 * 1024;
const MAX_ROWS = 100;
const MAX_MILESTONES = 300;
// Crane publishes no layout and its tracker takes house bills, bookings and references alike: 3 to 40 letters, digits
// and the punctuation they carry, with a digit.
const NUMBER = /^(?=[^0-9]*\d)[A-Z0-9#./-]{3,40}$/;
// 2026-10-09T20:00:00-04:00, an ISO time with or without seconds, fractions and an offset, or a bare date.
const CLOCK = /^(\d{4})-(\d{2})-(\d{2})(?:T(\d{2}):(\d{2})(?::(\d{2}))?(?:\.\d+)?(Z|[+-]\d{2}:?\d{2})?)?$/;
const CHALLENGE = /_cf_chl_opt|cf-turnstile|<title>\s*Just a moment|captcha-delivery|awswaf|Request unsuccessful\. Incapsula/i;

const squeeze = (value: string) => value.toUpperCase().replace(/\s+/gu, '');
const text = (value: unknown, max: number) => (typeof value === 'string' ? clean(value, max) : '');

/** The shipment the search matched: Crane's id for it and its own number. */
export interface CraneListing {
  id: string;
  shipmentNumber: string;
}

/** A Crane number, upper case and without spaces, as the tracking page sends it. */
export function normalizeCraneNumber(raw: string): string {
  const number = typeof raw === 'string' && raw.length <= 64 ? squeeze(raw) : '';
  if (!NUMBER.test(number)) throw new InvalidInputError(PROVIDER, `${PROVIDER} numbers are 3 to 40 letters and digits`);
  return number;
}

function readJson(body: string): unknown {
  if (CHALLENGE.test(body.slice(0, 64_000))) throw new ChallengeError(PROVIDER, `${PROVIDER} answered with a browser check`);
  try {
    return JSON.parse(body);
  } catch {
    throw new SchemaError(PROVIDER, `${PROVIDER} returned a reply that is not JSON`);
  }
}

/**
 * The shipment a search reply matched for the number: the one Crane numbers so, else the only one it listed, which
 * the number names by another of its references. No shipment is not found; several without the number are inconclusive.
 */
export function parseCraneSearch(body: string, raw: string): CraneListing {
  const number = normalizeCraneNumber(raw);
  const reply = readJson(body);
  if (!isRecord(reply) || typeof reply.totalCount !== 'number' || !Array.isArray(reply.shipments) || reply.shipments.length > MAX_ROWS) {
    throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid list of shipments`);
  }
  if (typeof reply.trackingNumber !== 'string' || squeeze(reply.trackingNumber) !== number) {
    throw new IndeterminateError(PROVIDER, `${PROVIDER} answered for another number`);
  }
  const listed = reply.shipments.map((row): CraneListing => {
    if (!isRecord(row) || typeof row.id !== 'string' || !row.id.trim() || typeof row.shipmentNumber !== 'string') {
      throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid shipment`);
    }
    return { id: row.id.trim(), shipmentNumber: squeeze(row.shipmentNumber) };
  });
  if (!listed.length) {
    if (reply.totalCount > 0) throw new IndeterminateError(PROVIDER, `${PROVIDER} counted shipments it did not list`);
    throw new NotFoundError(PROVIDER);
  }
  const named = listed.filter((row) => row.shipmentNumber === number);
  if (named.length === 1) return named[0]!;
  if (!named.length && listed.length === 1 && reply.totalCount === 1) return listed[0]!;
  throw new IndeterminateError(PROVIDER, `${PROVIDER} matched several shipments to the number`);
}

/** A milestone's time: an instant when it states its offset, else a wall clock, checked as a real date and time. */
function readClock(value: string): Pick<CarrierEvent, 'time' | 'local_time'> {
  const match = CLOCK.exec(value);
  if (!match) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid milestone time`);
  const [year, month, day, hour, minute] = match.slice(1, 6).map((part) => Number(part ?? 0)) as [number, number, number, number, number];
  const check = new Date(Date.UTC(year, month - 1, day, hour, minute));
  if (check.getUTCMonth() !== month - 1 || check.getUTCDate() !== day || check.getUTCHours() !== hour || check.getUTCMinutes() !== minute) {
    throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid milestone time`);
  }
  const date = `${match[1]}-${match[2]}-${match[3]}`;
  if (match[4] === undefined) return { local_time: date };
  const wall = `${date}T${match[4]}:${match[5]}:${match[6] ?? '00'}`;
  if (!match[7]) return { local_time: wall };
  const offset = match[7] === 'Z' ? 'Z' : match[7].replace(/^([+-]\d{2}):?(\d{2})$/u, '$1:$2');
  return { time: new Date(`${wall}${offset}`).toISOString() };
}

/** A place as the page names it: the place's name, else its town and state, then its country. */
function placeOf(value: unknown): string {
  if (!isRecord(value)) return '';
  const name = text(value.name, 120);
  const parts = [name || text(value.city, 120), name ? '' : text(value.state, 80), text(value.country, 80)].filter(Boolean);
  return [...new Set(parts)].join(', ');
}

const sortKey = (event: CarrierEvent) => (event.time ? Date.parse(event.time) : Date.parse(`${event.local_time!.length === 10 ? `${event.local_time}T00:00:00` : event.local_time}Z`));

/**
 * The shipment's reply: the milestones that happened, newest first, staged by Crane's codes and else the shared
 * wording rules, and its delivery by its status, with the service, the weight, the country it goes to and, on the way,
 * the day its delivery is estimated for. Remarks, references, invoices and the booking are left out.
 */
export function parseCraneShipment(body: string, raw: string, listing: CraneListing): CarrierResult {
  const number = normalizeCraneNumber(raw);
  const reply = readJson(body);
  if (!isRecord(reply)) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid shipment`);
  if (reply.id !== listing.id || typeof reply.shipmentNumber !== 'string' || squeeze(reply.shipmentNumber) !== listing.shipmentNumber) {
    throw new IndeterminateError(PROVIDER, `${PROVIDER} answered for another shipment`);
  }
  const milestones = reply.milestones ?? [];
  if (!Array.isArray(milestones) || milestones.length > MAX_MILESTONES) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid list of milestones`);

  const seen = new Set<string>();
  const events: { event: CarrierEvent; index: number }[] = [];
  milestones.forEach((milestone, index) => {
    if (!isRecord(milestone)) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid milestone`);
    if (milestone.actualDate === null || milestone.actualDate === undefined || milestone.actualDate === '') return;
    if (typeof milestone.actualDate !== 'string') throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid milestone time`);
    const code = text(milestone.code, 40).toUpperCase();
    const description = text(milestone.description, 300) || code;
    if (!description) return;
    const when = readClock(milestone.actualDate.trim());
    const location = placeOf(milestone.location);
    const key = JSON.stringify([when, code, description, location]);
    if (seen.has(key)) return;
    seen.add(key);
    const mapped = code ? craneMilestoneStage(code) : undefined;
    const worded = mapped ? null : classifyWording(description, 'in_transit');
    events.push({ index, event: { ...when, description, ...(location ? { location } : {}), ...(code ? { provider_code: code } : {}),
      ...(mapped ? { stage: mapped, stage_source: 'carrier_map' } : worded && worded.source !== 'none' ? { stage: worded.stage, stage_source: worded.source } : {}) } });
  });
  if (!events.length) throw new NoHistoryError(PROVIDER, undefined, { reason: 'listed' });

  // Newest first; milestones at one moment keep the reply's order of process, the later step first.
  events.sort((a, b) => sortKey(b.event) - sortKey(a.event) || b.index - a.index);
  const newestFirst = events.map(({ event }) => event);
  const latest = newestFirst[0]!;
  const delivered = text(reply.status, 60).toLowerCase() === 'delivered';
  const lead = leadingScan(newestFirst, statusMap);
  const stage: Stage | undefined = delivered ? 'delivered' : (lead?.stage as Stage | undefined);
  const cargo = isRecord(reply.cargo) ? reply.cargo : {};
  const pound = /^LBS?$/i.test(text(cargo.weightUnit, 10));
  const kilograms = typeof cargo.weight === 'number' && cargo.weight > 0 && (pound || /^KGS?$/i.test(text(cargo.weightUnit, 10)))
    ? Math.round(cargo.weight * (pound ? 453.59237 : 1000)) / 1000 : 0;
  const country = countryCode(isRecord(reply.destination) ? reply.destination.country : null);
  const service = text(reply.serviceLevel, 80);
  const estimate = stage === 'delivered' || stage === 'returned' ? undefined
    : /^(\d{4})-(\d{2})-(\d{2})/.exec(text(isRecord(reply.dates) ? reply.dates.estimatedDelivery : null, 40));
  return {
    status: stage ? languageStageStatus(stage) : 'unknown',
    ...(stage ? { current_stage: stage, current_stage_source: delivered ? 'carrier_map' : lead!.stage_source ?? 'carrier_map' } : {}),
    last_status_text: latest.description!,
    last_update: latest.time ?? null,
    ...(latest.local_time ? { last_update_local: latest.local_time } : {}),
    expected_delivery: estimate ? calendarDay(Number(estimate[1]), Number(estimate[2]), Number(estimate[3])) : null,
    ...(service ? { service_name: service } : {}),
    ...(kilograms ? { weight_kg: kilograms } : {}),
    ...(country ? { destination_country: country } : {}),
    ...(listing.shipmentNumber !== number ? { shipment_number: listing.shipmentNumber } : {}),
    events: newestFirst,
  };
}
