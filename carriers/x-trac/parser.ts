/**
 * X-TRAC's tracker. The tracking page asks `www.xtrac-express.com/api/public/tracking/query` for its
 * numbers, which answers code 200 with a row per number it holds: the number (`trackNumber`), a status
 * code (`status`) and the scans (`details`), each with a time X-TRAC's API documentation gives in UTC
 * (`createTime`), a place (`trackLocation`) and words (`trackContent`). The page's script also reads the
 * town, state and postcode the parcel goes to. A number it does not hold gets no row.
 */
import { ChallengeError, IndeterminateError, InvalidInputError, NoHistoryError, NotFoundError, SchemaError } from '../../core/errors/index.js';
import type { CarrierEvent, CarrierResult } from '../../core/result/index.js';
import { leadingScan } from '../../core/result/unstaged.js';
import { languageStageStatus, type Stage } from '../../core/status/index.js';
import { countryCode } from '../../core/time/index.js';
import { clean, cleanScalar } from '../../core/transport/text.js';
import { isRecord } from '../../core/types.js';
import { isXtracWording, NOT_FOUND_CODE, statusMap, xtracCodeStage, xtracStage } from './status.js';

export const PROVIDER = 'X-TRAC';
// A number's reply is a few kilobytes.
export const XTRAC_MAX_BYTES = 256 * 1024;
const MAX_ROWS = 100;
const MAX_SCANS = 300;
// EXTRA and eleven digits, or another reference the tracker takes: 6 to 40 letters, digits and hyphens, with a digit.
const NUMBER = /^(?=[A-Z-]*\d)[A-Z0-9-]{6,40}$/;
// "2025-11-21 14:45:10", seconds optional.
const CLOCK = /^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2})(?::(\d{2}))?$/;
const CHALLENGE = /_cf_chl_opt|cf-turnstile|<title>\s*Just a moment|captcha-delivery|awswaf/i;
// Scan stages that say more than an in-transit status code.
const LATER_SCAN_STAGES: ReadonlySet<string> = new Set(['customs', 'out_for_delivery', 'failed_attempt', 'ready_for_pickup']);

const squeeze = (value: string) => value.toUpperCase().replace(/\s+/gu, '');
const text = (value: unknown, max: number) => (typeof value === 'string' ? clean(value, max) : '');

/** An X-TRAC number, upper case and without spaces. */
export function normalizeXtracNumber(raw: string): string {
  const number = typeof raw === 'string' && raw.length <= 64 ? squeeze(raw) : '';
  if (!NUMBER.test(number)) throw new InvalidInputError(PROVIDER, `${PROVIDER} numbers are 6 to 40 letters, digits and hyphens`);
  return number;
}

/** A scan's instant, from the UTC clock the API documentation gives. */
function scanTime(value: unknown): string {
  const match = CLOCK.exec(text(value, 40));
  if (!match) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid scan time`);
  const [year, month, day, hour, minute] = match.slice(1, 6).map(Number) as [number, number, number, number, number];
  const date = new Date(Date.UTC(year, month - 1, day, hour, minute, Number(match[6] ?? 0)));
  if (date.getUTCMonth() !== month - 1 || date.getUTCDate() !== day || date.getUTCHours() !== hour) {
    throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid scan time`);
  }
  return date.toISOString();
}

/** The parcel's status code, as a string, or null when the row has none. */
function statusCode(value: unknown): string | null {
  if (value === null || value === undefined) return null;
  if (typeof value !== 'number' || !Number.isInteger(value)) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid status`);
  return String(value);
}

/** The town, state and postcode the tracking page shows as the destination; the town alone only until a scan names it. */
function addressOf(row: Record<string, unknown>, events: CarrierEvent[]): string {
  const [city, state, postcode] = [text(row.deliveryCity, 80), text(row.deliveryState, 40), cleanScalar(row.postCode, 16)];
  const scanned = events.some(({ location }) => location === [city, state].filter(Boolean).join(' '));
  return city && (postcode || !scanned) ? [[city, state].filter(Boolean).join(', '), postcode].filter(Boolean).join(' ') : postcode;
}

/**
 * The reply for one number: its row, with the scans staged by X-TRAC's wording and the shared rules,
 * and the parcel's stage by its status code. A row with the not-found code, or no row, is not found.
 */
export function parseXtracReply(body: string, raw: string): CarrierResult {
  const number = normalizeXtracNumber(raw);
  if (CHALLENGE.test(body.slice(0, 64_000))) throw new ChallengeError(PROVIDER, `${PROVIDER} answered with a browser check`);
  let payload: unknown;
  try {
    payload = JSON.parse(body);
  } catch {
    throw new SchemaError(PROVIDER, `${PROVIDER} returned a reply that is not JSON`);
  }
  if (!isRecord(payload) || typeof payload.code !== 'number') throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid reply`);
  if (payload.code !== 200) throw new IndeterminateError(PROVIDER, `${PROVIDER} refused the lookup`);
  if (payload.data !== null && (!Array.isArray(payload.data) || payload.data.length > MAX_ROWS)) {
    throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid list of parcels`);
  }
  const rows = payload.data ?? [];
  if (!rows.every(isRecord)) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid parcel`);
  const row = rows.find((candidate) => typeof candidate.trackNumber === 'string' && squeeze(candidate.trackNumber) === number);
  if (!row) throw new NotFoundError(PROVIDER);
  const code = statusCode(row.status);
  if (code === NOT_FOUND_CODE) throw new NotFoundError(PROVIDER);
  const scans = row.details ?? [];
  if (!Array.isArray(scans) || scans.length > MAX_SCANS) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid history`);

  const seen = new Set<string>();
  const events: CarrierEvent[] = [];
  for (const scan of scans) {
    if (!isRecord(scan)) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid scan`);
    const description = text(scan.trackContent, 300);
    if (!description) continue;
    const time = scanTime(scan.createTime);
    // The documentation's example scan gives the label's creation as its place: no place, then.
    const place = text(scan.trackLocation, 120);
    const location = place && !isXtracWording(place) ? place : '';
    const key = JSON.stringify([time, description]);
    if (seen.has(key)) continue;
    seen.add(key);
    const staged = xtracStage(description);
    events.push({ time, description, ...(location ? { location } : {}),
      ...(staged ? { stage: staged.stage, stage_source: staged.source } : {}) });
  }
  if (!events.length) throw new NoHistoryError(PROVIDER);

  // Newest first; scans at the same time keep the tracker's order.
  events.sort((a, b) => (a.time! < b.time! ? 1 : a.time! > b.time! ? -1 : 0));
  const latest = events[0]!;
  const lead = leadingScan(events, statusMap);
  const coded = code ? xtracCodeStage(code) : undefined;
  // The status code is the parcel's state; a newest scan out for delivery, at customs or after a failed
  // attempt says more than the code's "in transit".
  const scanned = lead?.stage as Stage | undefined;
  const stage = coded && !(coded === 'in_transit' && scanned && LATER_SCAN_STAGES.has(scanned)) ? coded : scanned;
  const source = stage === coded && coded ? 'carrier_map' : lead?.stage_source ?? 'carrier_map';
  const country = countryCode(row.deliveryCountry);
  const address = addressOf(row, events);
  return {
    status: stage ? languageStageStatus(stage) : 'unknown',
    ...(stage ? { current_stage: stage, current_stage_source: source } : {}),
    last_status_text: latest.description!,
    last_update: latest.time!,
    expected_delivery: null,
    ...(country ? { destination_country: country } : {}),
    ...(address ? { receiver_address: address } : {}),
    events,
  };
}
