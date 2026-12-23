/**
 * BlueSky Parcel's tracker. Its tracking page, `blueskyparcel.com/tracking/<numbers>`, is an Inertia page whose
 * `data-page` props hold a reply per number (`trackingResponses`). A number it has not looked up lately is
 * `pending` there, and the page polls `/tracking/<number>/poll` every two seconds until it answers `ready` with
 * the reply. A reply has a found flag (`state`), the scans (`items`: `datetime`, `location`, `description` and a
 * status code, `label`) and the carrier's word on the delivery (`carrierInformation.delivered`). A number it
 * holds nothing for gets `state` false and no scans, which the page shows as not found.
 *
 * The page shows a scan's own words, else the English label of its code from its own table, and no place for
 * code 99. A scan's time without an offset is a wall clock.
 */
import { load } from '../../core/transport/html.js';
import { ChallengeError, IndeterminateError, InvalidInputError, NoHistoryError, NotFoundError, SchemaError } from '../../core/errors/index.js';
import type { CarrierEvent, CarrierResult } from '../../core/result/index.js';
import { leadingScan } from '../../core/result/unstaged.js';
import { languageStageStatus, type Stage } from '../../core/status/index.js';
import { clean } from '../../core/transport/text.js';
import { isRecord } from '../../core/types.js';
import { blueskyLabel, blueskyStage, statusMap } from './status.js';

export const PROVIDER = 'BlueSky Parcel';
// The tracking page carries a list of every country, about 70 KB.
export const BLUESKY_MAX_BYTES = 1024 * 1024;
const MAX_EVENTS = 300;
// BlueSky publishes no layout: 6 to 40 letters, digits and hyphens, with a digit.
const NUMBER = /^(?=[A-Z-]*\d)[A-Z0-9-]{6,40}$/;
// "2026-03-10T13:21:37.000000Z", "2026-03-10 14:21:37" or another ISO time, seconds and offset optional.
const CLOCK = /^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})(?::(\d{2}))?(?:\.\d+)?(Z|[+-]\d{2}:?\d{2})?$/;
const CHALLENGE = /_cf_chl_opt|cf-turnstile|<title>\s*Just a moment|challenge-platform/i;
// A parcel the carrier marks delivered stays where its newest scan puts it when that scan already ends the trip.
const ENDS: ReadonlySet<string> = new Set(['delivered', 'returned', 'ready_for_pickup']);
// "Return to sender" and "Return converted": the parcel goes back, until "Return delivered" (9006).
const WAY_BACK: ReadonlySet<string> = new Set(['8000', '8501']);

const text = (value: unknown, max: number) => (typeof value === 'string' || typeof value === 'number' ? clean(String(value), max) : '');

/** A BlueSky Parcel number, upper case and without spaces. */
export function normalizeBlueskyNumber(raw: string): string {
  const number = typeof raw === 'string' && raw.length <= 64 ? raw.toUpperCase().replace(/\s+/gu, '') : '';
  if (!NUMBER.test(number)) throw new InvalidInputError(PROVIDER, `${PROVIDER} numbers are 6 to 40 letters, digits and hyphens`);
  return number;
}

/** A scan's time: an instant when it states its offset, else a wall clock, checked as a real date and time. */
function readClock(value: unknown): Pick<CarrierEvent, 'time' | 'local_time'> {
  const match = CLOCK.exec(text(value, 40));
  if (!match) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid scan time`);
  const [year, month, day, hour, minute] = match.slice(1, 6).map(Number) as [number, number, number, number, number];
  const check = new Date(Date.UTC(year, month - 1, day, hour, minute));
  if (check.getUTCMonth() !== month - 1 || check.getUTCDate() !== day || check.getUTCHours() !== hour) {
    throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid scan time`);
  }
  const wall = `${match[1]}-${match[2]}-${match[3]}T${match[4]}:${match[5]}:${match[6] ?? '00'}`;
  if (match[7]) {
    const offset = match[7] === 'Z' ? 'Z' : match[7].replace(/^([+-]\d{2}):?(\d{2})$/, '$1:$2');
    return { time: new Date(`${wall}${offset}`).toISOString() };
  }
  return { local_time: wall };
}

function json(body: string): unknown {
  if (CHALLENGE.test(body.slice(0, 64_000))) throw new ChallengeError(PROVIDER, `${PROVIDER} answered with a browser check`);
  try {
    return JSON.parse(body);
  } catch {
    throw new SchemaError(PROVIDER, `${PROVIDER} returned a reply that is not JSON`);
  }
}

/** What the tracking page holds for the number: its reply, or null while the tracker is still looking it up. */
export function readBlueskyPage(html: string, raw: string): Record<string, unknown> | null {
  const number = normalizeBlueskyNumber(raw);
  if (CHALLENGE.test(html.slice(0, 64_000))) throw new ChallengeError(PROVIDER, `${PROVIDER} answered with a browser check`);
  const data = load(html)('#app[data-page]').attr('data-page');
  if (!data) throw new SchemaError(PROVIDER, `${PROVIDER} omitted the tracking page data`);
  const page = json(data);
  if (!isRecord(page) || page.component !== 'Tracking' || !isRecord(page.props)) {
    throw new SchemaError(PROVIDER, `${PROVIDER} changed the tracking page`);
  }
  const replies = page.props.trackingResponses;
  if (!isRecord(replies)) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid list of parcels`);
  const reply = replies[number];
  if (reply === undefined) throw new IndeterminateError(PROVIDER, `${PROVIDER} answered without the number`);
  if (!isRecord(reply)) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid parcel`);
  return reply.pending === true ? null : reply;
}

/** The poll's answer: the reply once ready, or null while the tracker is still looking the number up. */
export function readBlueskyPoll(body: string): Record<string, unknown> | null {
  const poll = json(body);
  if (!isRecord(poll) || typeof poll.ready !== 'boolean') throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid poll`);
  if (!poll.ready) return null;
  if (!isRecord(poll.tracking)) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid parcel`);
  return poll.tracking;
}

/** One number's reply: its scans newest first, staged by their codes, and the carrier's word on the delivery. */
export function parseBlueskyReply(reply: Record<string, unknown>, raw: string): CarrierResult {
  normalizeBlueskyNumber(raw);
  if (typeof reply.state !== 'boolean') throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid parcel`);
  const scans = reply.items ?? [];
  if (!Array.isArray(scans) || scans.length > MAX_EVENTS) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid list of scans`);
  // The page shows every reply without the found flag as not found, whatever else it holds.
  if (!reply.state) throw new NotFoundError(PROVIDER);
  const carrier = reply.carrierInformation ?? null;
  if (carrier !== null && !isRecord(carrier)) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid carrier summary`);

  const seen = new Set<string>();
  const events: CarrierEvent[] = [];
  for (const scan of scans) {
    if (!isRecord(scan)) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid scan`);
    const code = text(scan.label, 40);
    // The page words a scan by its own words, else by its code's label, and leaves out one it cannot word.
    const own = text(scan.description, 300);
    const description = own || (code ? blueskyLabel(code) ?? '' : '');
    if (!description) continue;
    const when = readClock(scan.datetime);
    const location = code === '99' ? '' : text(scan.location, 160);
    const key = JSON.stringify([scan.datetime, location, own]);
    if (seen.has(key)) continue;
    seen.add(key);
    const staged = blueskyStage(code, description);
    events.push({ ...when, description, ...(location ? { location } : {}), ...(code ? { provider_code: code } : {}),
      ...(staged ? { stage: staged.stage, stage_source: staged.source } : {}),
      ...(WAY_BACK.has(code) ? { return_state: 'under_way' } : {}) });
  }
  if (!events.length) throw new NoHistoryError(PROVIDER, undefined, { reason: 'listed' });

  // Newest first, as the page sorts them; the reply's own order breaks ties.
  const sortKey = (event: CarrierEvent) => event.time ?? event.local_time!;
  events.sort((a, b) => (sortKey(a) < sortKey(b) ? 1 : sortKey(a) > sortKey(b) ? -1 : 0));
  const latest = events[0]!;
  const lead = leadingScan(events, statusMap);
  const scanned = lead?.stage as Stage | undefined;
  // The page heads a parcel the carrier marks delivered "Delivered on" its date.
  const delivered = carrier?.delivered === true && !(scanned && ENDS.has(scanned)) && !lead?.return_state;
  const stage: Stage | undefined = delivered ? 'delivered' : scanned;
  return {
    status: stage ? languageStageStatus(stage) : 'unknown',
    ...(stage ? { current_stage: stage, current_stage_source: delivered ? 'carrier_map' : lead!.stage_source ?? 'carrier_map' } : {}),
    last_status_text: latest.description!,
    last_update: latest.time ?? null,
    ...(latest.local_time ? { last_update_local: latest.local_time } : {}),
    expected_delivery: null,
    events,
  };
}
