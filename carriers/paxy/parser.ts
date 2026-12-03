/**
 * Paxy's tracker. The tracking page at tracking.paxy.pl posts the number as JSON (`tracking_number`) to
 * `/tracking/check`, which answers `status` "ok" and the parcel's `data`: its states (`items`, each with a
 * `state` code, a time in `carrierDate`, else `date`, a `country` code and a `city`), the courier that
 * delivers it (`carrier`: a name and a logo) and a link to that courier's tracking (`trackingLink`). A
 * number it holds nothing for gets no states and no courier, which the page words "No history for this
 * number". A refused lookup is `status` "error" with a message key, such as `error_invalid_format`.
 *
 * The page shows only the states it has a label for, and reads a time as the browser parses it: a time
 * without an offset is a wall clock.
 */
import { brandCarrierIds, carrierIdFromName } from '../../core/catalog/hints.js';
import { parseTrackingInput } from '../../core/detection/index.js';
import { ChallengeError, IndeterminateError, InvalidInputError, NoHistoryError, NotFoundError, SchemaError } from '../../core/errors/index.js';
import type { CarrierEvent, CarrierResult } from '../../core/result/index.js';
import { leadingScan } from '../../core/result/unstaged.js';
import { languageStageStatus, type Stage } from '../../core/status/index.js';
import { clean } from '../../core/transport/text.js';
import { isRecord } from '../../core/types.js';
import { paxyStateLabel, paxyStateStage, statusMap } from './status.js';

export const CARRIER = 'paxy';
export const PROVIDER = 'Paxy';
// A parcel's reply is a few kilobytes.
export const PAXY_MAX_BYTES = 256 * 1024;
const MAX_EVENTS = 300;
// Paxy publishes no layout. The page takes letters, digits, hyphens, underscores, dots and commas; a comma
// can join numbers, so one number is 5 to 40 of the others, with a digit.
const NUMBER = /^(?=[A-Z._-]*\d)[A-Z0-9._-]{5,40}$/;
// "2026-03-14 10:32:05" or an ISO time, with or without seconds, fractions and an offset.
const CLOCK = /^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})(?::(\d{2}))?(?:\.\d+)?(Z|[+-]\d{2}:?\d{2})?$/;
const CHALLENGE = /_cf_chl_opt|cf-turnstile|<title>\s*Just a moment|challenge-platform/i;
// The courier's number in its tracking link: letters and digits.
const PARTNER_NUMBER = /^[A-Z0-9]{6,40}$/;

const text = (value: unknown, max: number) => (typeof value === 'string' ? clean(value, max) : '');

/** A Paxy number, upper case and without spaces. */
export function normalizePaxyNumber(raw: string): string {
  const number = typeof raw === 'string' && raw.length <= 64 ? raw.toUpperCase().replace(/\s+/gu, '') : '';
  if (!NUMBER.test(number)) throw new InvalidInputError(PROVIDER, `${PROVIDER} numbers are 5 to 40 letters, digits, hyphens, underscores and dots`);
  return number;
}

/** Whether a body is Cloudflare's browser check rather than the tracker's reply. */
export const isPaxyChallenge = (body: string): boolean => CHALLENGE.test(body.slice(0, 64_000));

/** A state's time: an instant when it states its offset, else a wall clock, checked as a real date and time. */
function readClock(value: unknown): Pick<CarrierEvent, 'time' | 'local_time'> | null {
  if (typeof value === 'number' && Number.isFinite(value) && value > 946_684_800_000) return { time: new Date(value).toISOString() };
  const match = CLOCK.exec(text(value, 40));
  if (!match) return null;
  const [year, month, day, hour, minute] = match.slice(1, 6).map(Number) as [number, number, number, number, number];
  const check = new Date(Date.UTC(year, month - 1, day, hour, minute));
  if (check.getUTCMonth() !== month - 1 || check.getUTCDate() !== day || check.getUTCHours() !== hour || minute > 59) return null;
  const wall = `${match[1]}-${match[2]}-${match[3]}T${match[4]}:${match[5]}:${match[6] ?? '00'}`;
  if (match[7]) {
    const offset = match[7] === 'Z' ? 'Z' : match[7].replace(/^([+-]\d{2}):?(\d{2})$/, '$1:$2');
    return { time: new Date(`${wall}${offset}`).toISOString() };
  }
  return { local_time: wall };
}

/**
 * The courier that delivers the parcel and its number, from the courier link the page offers: the link must
 * open one catalog carrier's tracking for a number other than Paxy's, and a courier name, when it names a
 * catalog carrier or a brand of several, must name that one or its brand. The link is never followed.
 */
function deliveryPartner(data: Record<string, unknown>, own: string): Pick<CarrierResult, 'delivery_carrier' | 'delivery_tracking_number'> {
  const link = text(data.trackingLink, 1_000);
  if (!/^https?:\/\//i.test(link)) return {};
  const parsed = parseTrackingInput(link);
  const number = parsed.trackingNumber.toUpperCase();
  if (parsed.source !== 'link' || parsed.carrier === 'unknown' || parsed.carrier === CARRIER || number === own || !PARTNER_NUMBER.test(number)) return {};
  const name = isRecord(data.carrier) ? text(data.carrier.name, 80) : '';
  const named = name ? carrierIdFromName(name) : undefined;
  const brand = name && !named ? brandCarrierIds(name) : [];
  if ((named && named !== parsed.carrier) || (brand.length && !brand.includes(parsed.carrier))) return {};
  return { delivery_carrier: parsed.carrier, delivery_tracking_number: number };
}

/** The reply for one number: its states newest first, staged by Paxy's state codes, and the delivering courier. */
export function parsePaxyReply(body: string, raw: string): CarrierResult {
  const number = normalizePaxyNumber(raw);
  if (isPaxyChallenge(body)) throw new ChallengeError(PROVIDER, `${PROVIDER} answered with a browser check`);
  let reply: unknown;
  try {
    reply = JSON.parse(body);
  } catch {
    throw new SchemaError(PROVIDER, `${PROVIDER} returned a reply that is not JSON`);
  }
  if (!isRecord(reply)) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid reply`);
  if (reply.status === 'error') {
    // The page checks the same characters before it asks; a server that still refuses the shape refuses the number.
    if (reply.message === 'error_invalid_format') throw new InvalidInputError(PROVIDER, `${PROVIDER} refused the number's format`);
    throw new IndeterminateError(PROVIDER, `${PROVIDER} refused the lookup`);
  }
  if (reply.status !== 'ok' || !isRecord(reply.data)) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid reply`);
  const data = reply.data;
  const items = data.items ?? [];
  if (!Array.isArray(items) || items.length > MAX_EVENTS) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid list of states`);
  if (data.carrier != null && !isRecord(data.carrier)) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid courier`);
  const partner = deliveryPartner(data, number);
  // An unknown number gets nothing at all; a courier or its link without states is a parcel not scanned yet.
  if (!items.length && data.carrier == null && !text(data.trackingLink, 1_000)) throw new NotFoundError(PROVIDER);

  const seen = new Set<string>();
  const events: CarrierEvent[] = [];
  for (const item of items) {
    if (!isRecord(item)) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid state`);
    const code = text(item.state, 40);
    const description = code ? paxyStateLabel(code) : undefined;
    // The page leaves out a state it has no label for.
    if (!description) continue;
    const carrierDate = item.carrierDate;
    const when = readClock(carrierDate !== null && carrierDate !== undefined && carrierDate !== '' ? carrierDate : item.date);
    if (!when) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid state time`);
    const country = text(item.country, 8).toUpperCase();
    const location = [text(item.city, 120), /^[A-Z]{2}$/.test(country) ? country : ''].filter(Boolean).join(', ');
    const key = JSON.stringify([when, code, location]);
    if (seen.has(key)) continue;
    seen.add(key);
    const stage = paxyStateStage(code);
    events.push({ ...when, description, provider_code: code, ...(location ? { location } : {}),
      ...(stage ? { stage, stage_source: 'carrier_map' } : {}) });
  }
  if (!events.length) {
    throw new NoHistoryError(PROVIDER, undefined, { reason: 'listed',
      ...(partner.delivery_carrier ? { deliveryCarrier: partner.delivery_carrier, deliveryTrackingNumber: partner.delivery_tracking_number } : {}) });
  }

  // Newest first; states at the same time keep the reply's order.
  const sortKey = (event: CarrierEvent) => event.time ?? event.local_time!;
  events.sort((a, b) => (sortKey(a) < sortKey(b) ? 1 : sortKey(a) > sortKey(b) ? -1 : 0));
  const latest = events[0]!;
  const lead = leadingScan(events, statusMap);
  const stage = lead?.stage as Stage | undefined;
  return {
    status: stage ? languageStageStatus(stage) : 'unknown',
    ...(stage ? { current_stage: stage, current_stage_source: 'carrier_map' } : {}),
    last_status_text: latest.description!,
    last_update: latest.time ?? null,
    ...(latest.local_time ? { last_update_local: latest.local_time } : {}),
    expected_delivery: null,
    events,
    ...partner,
  };
}
