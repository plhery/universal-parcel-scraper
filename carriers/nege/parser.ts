/**
 * SST Express's tracker. The tracking page at sst.lt asks `sst.lt/api/tracking?number=` for one number,
 * which answers the number (`number`), the recipient's country (`recipient_country_code`), the delivery
 * terminal and a flag and a time for each milestone: `picked_up_from_sender`, `delivered_to_terminal`,
 * `delivered_to_warehouse`, `picked_up_from_terminal`, `delivered_to_country` (shown only for a recipient
 * abroad) and `delivered_to_recipient`, each with its `_date_time`. A number it does not hold gets HTTP 404
 * and the error `Siuntos numeris nerastas`, "shipment number not found". `overhead` turns true once the
 * client has used up its hourly lookups.
 *
 * The page hands a milestone's time to the browser's clock unchanged, so a time without an offset is a
 * wall clock.
 */
import { ChallengeError, IndeterminateError, InvalidInputError, NoHistoryError, NotFoundError, RateLimitedError, SchemaError,
  TransportError } from '../../core/errors/index.js';
import type { CarrierEvent, CarrierResult } from '../../core/result/index.js';
import { languageStageStatus } from '../../core/status/index.js';
import { countryCode } from '../../core/time/index.js';
import { clean } from '../../core/transport/text.js';
import { isRecord } from '../../core/types.js';
import { negeMilestoneStage } from './status.js';

export const PROVIDER = 'SST Express';
// A reply is a few hundred bytes.
export const NEGE_MAX_BYTES = 64 * 1024;
// The tracker refuses anything but letters and digits and publishes no layout: 5 to 20 of them, with a digit.
const NUMBER = /^(?=[A-Z]*\d)[A-Z0-9]{5,20}$/;
// "2026-03-10 14:21:37" or an ISO time, with or without seconds, fractions and an offset.
const CLOCK = /^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})(?::(\d{2}))?(?:\.\d+)?(Z|[+-]\d{2}:?\d{2})?$/;
const CHALLENGE = /_cf_chl_opt|cf-turnstile|<title>\s*Just a moment|challenge-platform/i;
const NOT_FOUND = 'Siuntos numeris nerastas';

/** The milestones in the page's order, with its heading for each; `abroad` replaces it for a recipient outside Lithuania. */
const MILESTONES: readonly { code: string; heading: string; abroad?: string; abroadOnly?: true }[] = [
  { code: 'picked_up_from_sender', heading: 'Paimta iš siuntėjo.' },
  { code: 'delivered_to_terminal', heading: 'Pristatyta į terminalą.' },
  { code: 'delivered_to_warehouse', heading: 'Pristatyta į sandėlį.' },
  { code: 'picked_up_from_terminal', heading: 'Paimta iš terminalo.', abroad: 'Išvyko iš Lietuvos.' },
  { code: 'delivered_to_country', heading: 'Atvyko į paskirties šalį.', abroadOnly: true },
  { code: 'delivered_to_recipient', heading: 'Pristatyta gavėjui.' },
];

const squeeze = (value: string) => value.toUpperCase().replace(/\s+/gu, '');
const text = (value: unknown, max: number) => (typeof value === 'string' ? clean(value, max) : '');

/** An SST Express number, upper case and without spaces. */
export function normalizeNegeNumber(raw: string): string {
  const number = typeof raw === 'string' && raw.length <= 64 ? squeeze(raw) : '';
  if (!NUMBER.test(number)) throw new InvalidInputError(PROVIDER, `${PROVIDER} numbers are 5 to 20 letters and digits`);
  return number;
}

/** A milestone's flag, which the page reads as any truthy value: a boolean, 0 or 1, or their text. */
function reached(value: unknown): boolean {
  if (value === null || value === undefined || typeof value === 'boolean') return value === true;
  if (typeof value === 'number' && (value === 0 || value === 1)) return value === 1;
  if (typeof value === 'string' && /^(?:|0|1|true|false)$/i.test(value.trim())) return /^(?:1|true)$/i.test(value.trim());
  throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid milestone`);
}

/** A milestone's time: an instant when it states its offset, else a wall clock; null when the tracker gives none. */
function readClock(value: unknown): Pick<CarrierEvent, 'time' | 'local_time'> | null {
  const raw = text(value, 40);
  if (!raw || raw.startsWith('0000-00-00')) return null;
  const match = CLOCK.exec(raw);
  if (!match) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid milestone time`);
  const [year, month, day, hour, minute] = match.slice(1, 6).map(Number) as [number, number, number, number, number];
  const check = new Date(Date.UTC(year, month - 1, day, hour, minute));
  if (check.getUTCMonth() !== month - 1 || check.getUTCDate() !== day || check.getUTCHours() !== hour) {
    throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid milestone time`);
  }
  const wall = `${match[1]}-${match[2]}-${match[3]}T${match[4]}:${match[5]}:${match[6] ?? '00'}`;
  if (match[7]) {
    const offset = match[7] === 'Z' ? 'Z' : match[7].replace(/^([+-]\d{2}):?(\d{2})$/, '$1:$2');
    return { time: new Date(`${wall}${offset}`).toISOString() };
  }
  return { local_time: wall };
}

/**
 * The tracker's reply for one number, with the HTTP status it came with: the milestones it marks reached,
 * newest first, and the parcel's stage by the furthest of them, as the page's progress rail shows it.
 */
export function parseNegeReply(body: string, raw: string, status = 200): CarrierResult {
  const number = normalizeNegeNumber(raw);
  if (CHALLENGE.test(body.slice(0, 64_000))) throw new ChallengeError(PROVIDER, `${PROVIDER} answered with a browser check`);
  let reply: unknown;
  try {
    reply = JSON.parse(body);
  } catch {
    // A 404 page instead of the route's JSON is a moved service, not a missing parcel.
    if (status === 404) throw new TransportError(PROVIDER, `${PROVIDER} tracker is unavailable`, { status });
    throw new SchemaError(PROVIDER, `${PROVIDER} returned a reply that is not JSON`);
  }
  if (!isRecord(reply)) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid reply`);
  if (reply.overhead === true) throw new RateLimitedError(PROVIDER);
  if (reply.error !== undefined && reply.error !== null) {
    if (text(reply.error, 200) === NOT_FOUND) throw new NotFoundError(PROVIDER);
    throw new IndeterminateError(PROVIDER, `${PROVIDER} refused the lookup`);
  }
  if (status === 404) throw new TransportError(PROVIDER, `${PROVIDER} tracker is unavailable`, { status });
  // The page calls a reply without the number incomplete.
  if (typeof reply.number !== 'string' && typeof reply.number !== 'number') {
    throw new IndeterminateError(PROVIDER, `${PROVIDER} answered without the number`);
  }
  if (squeeze(String(reply.number)) !== number) throw new IndeterminateError(PROVIDER, `${PROVIDER} answered for another number`);

  const country = countryCode(text(reply.recipient_country_code, 8));
  const abroad = country !== null && country !== 'LT';
  const events: CarrierEvent[] = [];
  let furthest: (typeof MILESTONES)[number] | undefined;
  for (const milestone of MILESTONES) {
    if (milestone.abroadOnly && !abroad) continue;
    if (!reached(reply[milestone.code])) continue;
    furthest = milestone;
    const when = readClock(reply[`${milestone.code}_date_time`]);
    if (!when) continue;
    events.push({ ...when, description: abroad && milestone.abroad ? milestone.abroad : milestone.heading,
      provider_code: milestone.code, stage: negeMilestoneStage(milestone.code)!, stage_source: 'carrier_map' });
  }
  // A shipment the tracker holds with no milestone reached, or none dated, has no history yet.
  if (!furthest || !events.length) throw new NoHistoryError(PROVIDER, undefined, { reason: 'listed' });
  const stage = negeMilestoneStage(furthest.code)!;
  const heading = abroad && furthest.abroad ? furthest.abroad : furthest.heading;

  // Newest first; milestones at the same time keep the page's order, the later one first.
  events.reverse();
  const sortKey = (event: CarrierEvent) => event.time ?? event.local_time!;
  events.sort((a, b) => (sortKey(a) < sortKey(b) ? 1 : sortKey(a) > sortKey(b) ? -1 : 0));
  const latest = events[0]!;
  return {
    status: languageStageStatus(stage),
    current_stage: stage,
    current_stage_source: 'carrier_map',
    provider_code: furthest.code,
    last_status_text: heading,
    last_update: latest.time ?? null,
    ...(latest.local_time ? { last_update_local: latest.local_time } : {}),
    expected_delivery: null,
    ...(country ? { destination_country: country } : {}),
    events,
  };
}
