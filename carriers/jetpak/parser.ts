/**
 * Jetpak's tracker. The tracking page at my.jetpak.com asks
 * `api/extbooking/v1/trackandtrace/shipments/bookinginfo?awbNumber=` for a booking reference, which
 * answers the booking: its reference (`awbNumber`), a status (`status`, 4 once delivered), its
 * transport plan's events (`transportEvents`) and the planned delivery (`transportInfo`). A
 * reference it does not hold gets HTTP 200 with an empty body.
 *
 * The page lists the events Jetpak reported, or the proof of delivery, with the event's name, its
 * transfer point and the time it was reported. Those are read, with the status, the latest planned
 * delivery time, the recipient's name and address, the sender's name and the weight, which the page
 * shows in kilograms: the sender's address, the door codes, the customer reference and the
 * proof-of-delivery images are left in the reply.
 */
import { ChallengeError, IndeterminateError, InvalidInputError, NoHistoryError, NotFoundError, SchemaError } from '../../core/errors/index.js';
import type { CarrierEvent, CarrierResult } from '../../core/result/index.js';
import { leadingScan } from '../../core/result/unstaged.js';
import { classifyWording, languageStageStatus, type Stage } from '../../core/status/index.js';
import type { CarrierStatusMap } from '../../core/status/statusMap.js';
import { countryCode } from '../../core/time/index.js';
import { clean } from '../../core/transport/text.js';
import { isRecord } from '../../core/types.js';

export const PROVIDER = 'Jetpak';
// A booking's reply is a few kilobytes; proof-of-delivery images come as references.
export const JETPAK_MAX_BYTES = 512 * 1024;
const MAX_EVENTS = 200;
// A booking reference: JET or 999 and more, or another reference the tracker takes, 4 to 40 letters and digits with a digit.
const NUMBER = /^(?=[A-Z-]*\d)[A-Z0-9-]{4,40}$/;
// "2025-11-21T14:45:10", with or without seconds, fractions and an offset.
const CLOCK = /^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})(?::(\d{2}))?(?:\.\d+)?(Z|[+-]\d{2}:?\d{2})?$/;
const CHALLENGE = /_cf_chl_opt|cf-turnstile|<title>\s*Just a moment|captcha-delivery|awswaf/i;
/** The booking status the tracking page reads as delivered. */
export const DELIVERED_STATUS = 4;

/** Jetpak's event names are free text: they are staged by the shared rules, and the proof of delivery as a delivery. */
export const statusMap: CarrierStatusMap = { stage: () => undefined, gaps: [] };

const text = (value: unknown, max: number) => (typeof value === 'string' ? clean(value, max) : '');

/** A Jetpak booking reference, upper case and without spaces, as the tracking page sends it. */
export function normalizeJetpakNumber(raw: string): string {
  const number = typeof raw === 'string' && raw.length <= 64 ? raw.toUpperCase().replace(/\s+/gu, '') : '';
  if (!NUMBER.test(number)) throw new InvalidInputError(PROVIDER, `${PROVIDER} booking references are 4 to 40 letters and digits`);
  return number;
}

interface Clock { day: string; clock: string; instant?: string }

/** A time as Jetpak writes it: an instant when it states its offset, else a wall clock. */
function readClock(value: unknown): Clock | null {
  const match = CLOCK.exec(text(value, 40));
  if (!match) return null;
  const [year, month, day, hour, minute] = match.slice(1, 6).map(Number) as [number, number, number, number, number];
  const check = new Date(Date.UTC(year, month - 1, day, hour, minute));
  if (check.getUTCMonth() !== month - 1 || check.getUTCDate() !== day || check.getUTCHours() !== hour) return null;
  const clock = `${match[4]}:${match[5]}:${match[6] ?? '00'}`;
  const result: Clock = { day: `${match[1]}-${match[2]}-${match[3]}`, clock };
  if (match[7]) {
    const offset = match[7] === 'Z' ? 'Z' : match[7].replace(/^([+-]\d{2}):?(\d{2})$/, '$1:$2');
    result.instant = new Date(`${result.day}T${clock}${offset}`).toISOString();
  }
  return result;
}

/** Who the booking is delivered to: the name, the street with its number, the postcode and the town. The door code is not read. */
function recipientOf(value: unknown): Pick<CarrierResult, 'receiver_name' | 'receiver_address' | 'destination_country'> {
  if (!isRecord(value)) return {};
  const name = text(value.name, 120);
  const address = [[text(value.streetAddress, 120), text(value.streetNumber, 20)], [text(value.postcode, 20), text(value.city, 80)]]
    .map(parts => parts.filter(Boolean).join(' ')).filter(Boolean).join('\n');
  const country = countryCode(text(value.country, 40));
  return { ...(name ? { receiver_name: name } : {}), ...(address ? { receiver_address: address } : {}),
    ...(country ? { destination_country: country } : {}) };
}

/** Who sends the booking, by name alone, and its weight in kilograms. */
function consignmentOf(booking: Record<string, unknown>): Pick<CarrierResult, 'sender_name' | 'weight_kg'> {
  const sender = isRecord(booking.pickupAddress) ? text(booking.pickupAddress.name, 120) : '';
  const weight = booking.packageWeight;
  return { ...(sender ? { sender_name: sender } : {}),
    ...(typeof weight === 'number' && weight > 0 && weight < 100_000 ? { weight_kg: weight } : {}) };
}

/** The booking for one reference: the events Jetpak reported, newest first, staged by their names. */
export function parseJetpakReply(body: string, raw: string): CarrierResult {
  const number = normalizeJetpakNumber(raw);
  const trimmed = body.trim();
  // The tracker answers a reference it does not hold with an empty body, as the page reads it.
  if (!trimmed || trimmed === 'null') throw new NotFoundError(PROVIDER);
  if (CHALLENGE.test(trimmed.slice(0, 64_000))) throw new ChallengeError(PROVIDER, `${PROVIDER} answered with a browser check`);
  let booking: unknown;
  try {
    booking = JSON.parse(trimmed);
  } catch {
    throw new SchemaError(PROVIDER, `${PROVIDER} returned a reply that is not JSON`);
  }
  if (!isRecord(booking) || typeof booking.awbNumber !== 'string') throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid booking`);
  if (normalizeJetpakNumber(booking.awbNumber) !== number) throw new IndeterminateError(PROVIDER, `${PROVIDER} answered with another booking`);
  const planned = booking.transportEvents ?? [];
  if (!Array.isArray(planned) || planned.length > MAX_EVENTS) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid list of events`);

  const seen = new Set<string>();
  const events: CarrierEvent[] = [];
  for (const event of planned) {
    if (!isRecord(event)) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid event`);
    // The page lists what Jetpak reported and the proof of delivery; the rest of the plan has not happened yet.
    if (event.isReported !== true && event.isPod !== true) continue;
    const description = text(event.eventNameTranslation, 200) || text(event.name, 200);
    if (!description || event.localReportedDateTime === null || event.localReportedDateTime === undefined) continue;
    const at = readClock(event.localReportedDateTime);
    if (!at) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid event time`);
    const location = text(event.transferPointName, 120);
    const when = at.instant ? { time: at.instant } : { local_time: `${at.day}T${at.clock}` };
    const key = JSON.stringify([when, description]);
    if (seen.has(key)) continue;
    seen.add(key);
    const worded = classifyWording(description, 'in_transit');
    const staged = event.isPod === true ? { stage: 'delivered' as Stage, source: 'carrier_map' } : worded.source !== 'none' ? worded : null;
    events.push({ ...when, description, ...(location ? { location } : {}),
      ...(staged ? { stage: staged.stage, stage_source: staged.source } : {}) });
  }
  if (!events.length) throw new NoHistoryError(PROVIDER);

  // Newest first, by instant or wall clock as each event gives it; the plan's own order breaks ties.
  const sortKey = (event: CarrierEvent) => event.time ?? event.local_time!;
  events.reverse().sort((a, b) => (sortKey(a) < sortKey(b) ? 1 : sortKey(a) > sortKey(b) ? -1 : 0));
  const latest = events[0]!;
  const delivered = booking.status === DELIVERED_STATUS;
  const lead = leadingScan(events, statusMap);
  const stage = delivered ? 'delivered' : lead?.stage as Stage | undefined;
  const info = isRecord(booking.transportInfo) ? booking.transportInfo : {};
  const due = delivered ? null : readClock(info.localDeliveryDateTime);
  return {
    status: stage ? languageStageStatus(stage) : 'unknown',
    ...(stage ? { current_stage: stage, current_stage_source: delivered ? 'carrier_map' : lead!.stage_source ?? 'carrier_map' } : {}),
    last_status_text: latest.description!,
    last_update: latest.time ?? null,
    ...(latest.local_time ? { last_update_local: latest.local_time } : {}),
    expected_delivery: due ? due.instant ?? `${due.day} ${due.clock.slice(0, 5)}` : null,
    ...recipientOf(booking.deliveryAddress),
    ...consignmentOf(booking),
    events,
  };
}
