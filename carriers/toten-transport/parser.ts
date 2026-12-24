/**
 * Toten Transport's tracker. The tracking page at sporing.toten-transport.no asks its `api.php` for a GSIN
 * (`type=gsin`) or an SSCC (`type=sscc`), telling them apart by their prefix, and gets JSON: `success` and,
 * for a shipment it holds, `data` with the scans (`events`: `status`, `statusCode`, `timestamp`, `date`,
 * `time`), newest first, and the pickup and delivery places. A number it does not hold gets HTTP 404 with
 * `success` false and the error "Ingen forsendelse funnet med dette sendingsnummer" (or "kollinummer").
 *
 * A status can end with the leg it belongs to (`#A` and a number for the pickup, `#L` for the delivery), a
 * user login, or a place or firm name in capitals: the page shows it without them, and so does the adapter.
 * The page shows a scan's date and time as they come, without a zone: a wall clock.
 */
import { IndeterminateError, InvalidInputError, NoHistoryError, NotFoundError, SchemaError } from '../../core/errors/index.js';
import type { CarrierEvent, CarrierResult } from '../../core/result/index.js';
import { leadingScan } from '../../core/result/unstaged.js';
import { languageStageStatus, type Stage } from '../../core/status/index.js';
import { clean, cleanScalar } from '../../core/transport/text.js';
import { isRecord } from '../../core/types.js';
import { statusMap, totenStage } from './status.js';

export const PROVIDER = 'Toten Transport';
export const TOTEN_MAX_BYTES = 512 * 1024;
const MAX_EVENTS = 300;
// A GSIN or an SSCC, or another reference the tracker may take: 6 to 40 letters and digits, with a digit.
const NUMBER = /^(?=[A-Z]*\d)[A-Z0-9]{6,40}$/;
const DATE = /^(\d{4})-(\d{2})-(\d{2})$/;
const TIME = /^(\d{2}):(\d{2})(?::(\d{2}))?$/;
const NOT_FOUND = /^Ingen forsendelse funnet/i;

export type TotenType = 'gsin' | 'sscc';

/** The number as the tracking page sends it, and the type it asks for, by the number's prefix. */
export interface TotenQuery {
  readonly type: TotenType;
  readonly number: string;
}

/**
 * A Toten Transport number, upper case and without spaces, with the page's type and its prefix rules: a
 * number starting with 401 or 70 is a GSIN, without the 401 before 70; one starting with 00 or 37 an SSCC,
 * with 00 before a bare 37; any other a GSIN.
 */
export function totenQuery(raw: string): TotenQuery {
  const typed = typeof raw === 'string' && raw.length <= 64 ? raw.toUpperCase().replace(/\s+/gu, '') : '';
  if (!NUMBER.test(typed)) throw new InvalidInputError(PROVIDER, `${PROVIDER} numbers are 6 to 40 letters and digits`);
  if (typed.startsWith('401') || typed.startsWith('70')) return { type: 'gsin', number: typed.startsWith('40170') ? typed.slice(3) : typed };
  if (typed.startsWith('37')) return { type: 'sscc', number: `00${typed}` };
  if (typed.startsWith('00')) return { type: 'sscc', number: typed };
  return { type: 'gsin', number: typed };
}

/** The status as the page shows it before its labels: without its leg, a login, or a trailing name in capitals. */
function cleanStatus(raw: string): string {
  return raw.split('#')[0]!.trim()
    .replace(/\s*login:\s*\d+/giu, '').trim()
    .replace(/\s*,\s+[A-ZÆØÅ0-9][A-ZÆØÅ0-9\s/]{1,}$/u, '').trim()
    .replace(/\s+-\s+[A-ZÆØÅ][A-ZÆØÅ0-9\s/]{1,}$/u, '').trim();
}

/** A scan's wall clock from its date and time, checked as a real date and time; a date alone stays a date. */
function readClock(date: unknown, time: unknown): string | null {
  const day = DATE.exec(clean(date, 20));
  if (!day) return null;
  const [year, month, dayOfMonth] = day.slice(1, 4).map(Number) as [number, number, number];
  const check = new Date(Date.UTC(year, month - 1, dayOfMonth));
  if (check.getUTCMonth() !== month - 1 || check.getUTCDate() !== dayOfMonth) return null;
  const clock = clean(time, 20);
  if (!clock) return day[0];
  const hours = TIME.exec(clock);
  if (!hours || Number(hours[1]) > 23 || Number(hours[2]) > 59 || Number(hours[3] ?? 0) > 59) return null;
  return `${day[0]}T${hours[1]}:${hours[2]}:${hours[3] ?? '00'}`;
}

/** The tracker's error for a number it does not hold, or for a request it refused. */
function refusal(reply: Record<string, unknown>): never {
  if (NOT_FOUND.test(clean(reply.error, 200))) throw new NotFoundError(PROVIDER);
  throw new IndeterminateError(PROVIDER, `${PROVIDER} refused the lookup`);
}

/**
 * The shipment's reply: its scans newest first, staged by the page's phrases and the shared rules, without
 * the pickup scans the page drops after a proven delivery. The page's "Til" (to) place is the recipient's town;
 * its "Fra" (from) place, the sender's, stays out.
 */
export function parseTotenReply(body: string): CarrierResult {
  let reply: unknown;
  try {
    reply = JSON.parse(body);
  } catch {
    throw new SchemaError(PROVIDER, `${PROVIDER} returned a reply that is not JSON`);
  }
  if (!isRecord(reply) || typeof reply.success !== 'boolean') throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid reply`);
  if (!reply.success || reply.data === null || reply.data === undefined) refusal(reply);
  const shipment = reply.data;
  if (!isRecord(shipment)) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid shipment`);
  const scans = shipment.events ?? [];
  if (!Array.isArray(scans) || scans.length > MAX_EVENTS) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid list of scans`);

  // Oldest first, as the page walks them: a pickup scan after a proof of delivery is a mistake it drops.
  const read: { clock: string; status: string; code: string }[] = [];
  let delivered: string | null = null;
  for (const scan of (scans as unknown[]).slice().reverse()) {
    if (!isRecord(scan)) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid scan`);
    const raw = clean(scan.status, 400);
    if (!raw) continue;
    const clock = readClock(scan.date, scan.time);
    if (!clock) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid scan time`);
    const code = cleanScalar(scan.statusCode, 40);
    if (code === 'POD' && /#L\d+/iu.test(raw)) delivered = clock;
    if (/#A\d+/iu.test(raw) && delivered !== null && clock > delivered) continue;
    read.push({ clock, status: cleanStatus(raw), code });
  }

  const seen = new Set<string>();
  const events: CarrierEvent[] = [];
  for (const { clock, status, code } of read.reverse()) {
    if (!status) continue;
    const key = JSON.stringify([clock, status.toLowerCase()]);
    if (seen.has(key)) continue;
    seen.add(key);
    const staged = totenStage(status);
    events.push({ local_time: clock, description: status, ...(code ? { provider_code: code } : {}),
      ...(staged ? { stage: staged.stage, stage_source: staged.source } : {}) });
  }
  if (!events.length) throw new NoHistoryError(PROVIDER, undefined, { reason: 'listed' });

  // Newest first, as the page lists them; the reply's own order breaks ties.
  events.sort((a, b) => (a.local_time! < b.local_time! ? 1 : a.local_time! > b.local_time! ? -1 : 0));
  const latest = events[0]!;
  const delivery = isRecord(shipment.delivery) ? shipment.delivery : {};
  const town = clean(delivery.city, 80);
  const postcode = cleanScalar(delivery.zipcode, 12);
  const lead = leadingScan(events, statusMap);
  const stage = lead?.stage as Stage | undefined;
  return {
    status: stage ? languageStageStatus(stage) : 'unknown',
    ...(stage ? { current_stage: stage, current_stage_source: lead!.stage_source ?? 'carrier_map' } : {}),
    last_status_text: latest.description!,
    last_update: null,
    last_update_local: latest.local_time!,
    expected_delivery: null,
    ...(/\p{L}{2}/u.test(town) ? { receiver_address: /[1-9]/.test(postcode) ? `${postcode} ${town}` : town } : {}),
    events,
  };
}
