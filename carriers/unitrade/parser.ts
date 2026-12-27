/**
 * Unitrade's UNI DIGITAL LOGISTICS tracker. The tracking page at unitrade.youtrack.info asks
 * `api.unitrade.space/v1/public/track-events` with JSON arrays of Unitrade's own numbers in
 * `trackNumbers` and of order or marketplace numbers in `externalNumbers`. It answers an array with
 * a card per number it holds: the numbers (`trackNumber`, `externalNumber`), when the parcel was
 * registered (`createdAt`) and its events (`trackEvents`), each an event type (`type`), its time
 * (`moment`) and, for a cancellation, a reason (`cancellationReasonType`). A number it does not
 * hold has no card, and the page lists it as not found.
 */
import { normalizeTrackingNumber } from '../../core/detection/index.js';
import { IndeterminateError, InvalidInputError, NotFoundError, SchemaError } from '../../core/errors/index.js';
import type { CarrierEvent, CarrierResult } from '../../core/result/index.js';
import { languageStageStatus, type Stage } from '../../core/status/index.js';
import { isRecord } from '../../core/types.js';
import { unitradeCodeStage, unitradeStatusText } from './status.js';

export const PROVIDER = 'unitrade';
// A card is a few hundred bytes; the page asks for up to a hundred numbers at once.
export const UNITRADE_MAX_BYTES = 512 * 1024;
const MAX_EVENTS = 200;
// An order, marketplace or Unitrade number: letters and digits with a digit, as the page sends it.
const NUMBER = /^(?=[A-Z-]*\d)[A-Z0-9-]{5,40}$/;
// The page's test for Unitrade's own numbers, which it sends as `trackNumbers`: three letters or digits, seven digits
// and two letters or digits anywhere in what was typed.
const OWN = /[A-Z0-9]{3}\d{7}[A-Z0-9]{2}/;
// An ISO time, with or without seconds, fractions and an offset.
const CLOCK = /^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})(?::(\d{2}))?(?:\.\d+)?(Z|[+-]\d{2}:?\d{2})?$/;
const AWAIT = 1;
const CANCELLED = 5000;
// The page shows an "almost" event as the step it precedes, and then leaves that step's own event out.
const ALMOST: ReadonlyMap<number, number> = new Map([[149, 150], [199, 201], [249, 250]]);
// The page's English wording for a cancellation's reason.
const REASONS: ReadonlyMap<number, string> = new Map([
  [1, 'Lost'], [2, 'Not picked up at the pickup point'], [3, 'Prohibited items'], [4, 'The parcel was not sent'],
  [5, 'Marketplace cancellation'], [6, 'Buyer refusal'], [7, 'Last mile not approved'], [8, 'Canceled by seller'],
  [9, 'Oversized'], [10, 'Customs prohibited'], [11, 'Re-export'], [12, 'Customs prohibited — incorrect passport data'],
  [13, 'Lost by first mile'], [14, 'Lost at export customs'], [15, 'Lost at an unknown stage'], [16, 'Lost by last mile'],
  [17, 'The parcel was not sent'], [18, 'Customs clearance cessation — other'], [19, 'Customs cancellation — no valid passport data'],
  [20, 'Customs cancellation — no required documents'], [21, 'Customs cancellation — commercial or non-personal use'],
  [22, 'Customs cancellation — unpaid customs duty'], [23, 'Overweight'], [50, 'Underweight'],
]);

/** A number for Unitrade's tracker, upper case and without spaces. */
export function normalizeUnitradeNumber(raw: string): string {
  const number = typeof raw === 'string' && raw.length <= 64 ? normalizeTrackingNumber(raw) : '';
  if (!NUMBER.test(number)) throw new InvalidInputError(PROVIDER, 'Enter a Unitrade, order or marketplace number of 5 to 40 letters and digits');
  return number;
}

/** The query the page sends for one number: Unitrade's own in `trackNumbers`, any other in `externalNumbers`. */
export function unitradeQuery(number: string): string {
  const own = OWN.test(number);
  const list = (values: string[]) => encodeURIComponent(JSON.stringify(values));
  return `trackNumbers=${list(own ? [number] : [])}&externalNumbers=${list(own ? [] : [number])}`;
}

const invalid = (message: string): never => { throw new SchemaError(PROVIDER, message); };
const same = (value: unknown, number: string) => typeof value === 'string' && normalizeTrackingNumber(value) === number;

/** An event's time: an instant when it states its offset, else its wall clock. */
function readClock(value: unknown): Pick<CarrierEvent, 'time' | 'local_time'> | null {
  const match = CLOCK.exec(typeof value === 'string' ? value.trim() : '');
  if (!match) return null;
  const [year, month, day, hour, minute] = match.slice(1, 6).map(Number) as [number, number, number, number, number];
  const check = new Date(Date.UTC(year, month - 1, day, hour, minute));
  if (year < 2001 || check.getUTCMonth() !== month - 1 || check.getUTCDate() !== day || check.getUTCHours() !== hour) return null;
  const wall = `${match[1]}-${match[2]}-${match[3]}T${match[4]}:${match[5]}:${match[6] ?? '00'}`;
  if (!match[7]) return { local_time: wall };
  const offset = match[7] === 'Z' ? 'Z' : match[7].replace(/^([+-]\d{2}):?(\d{2})$/, '$1:$2');
  return { time: new Date(`${wall}${offset}`).toISOString() };
}

const sortKey = (event: CarrierEvent) => event.time ?? event.local_time!;

/**
 * Reads the card for one number. Its events keep the page's step wording; a cancellation names
 * its reason. The card carries no place, so the events have none.
 */
export function parseUnitrade(payload: unknown, raw: string): CarrierResult {
  const number = normalizeUnitradeNumber(raw);
  if (!Array.isArray(payload)) return invalid('Unitrade returned an invalid reply');
  // The page lists a number without a card as not found.
  if (payload.length === 0) throw new NotFoundError(PROVIDER, 'Unitrade has no parcel under this number');
  const card = payload.find((item): item is Record<string, unknown> => isRecord(item)
    && (same(item.trackNumber, number) || same(item.externalNumber, number)));
  if (!card) throw new IndeterminateError(PROVIDER, 'Unitrade answered for another parcel');
  const scans = card.trackEvents ?? [];
  if (!Array.isArray(scans) || scans.length > MAX_EVENTS) return invalid('Unitrade returned an invalid list of events');

  const types = new Set(scans.map((scan) => (isRecord(scan) ? scan.type : undefined)));
  const seen = new Set<string>();
  const events: CarrierEvent[] = [];
  for (const scan of scans) {
    if (!isRecord(scan) || typeof scan.type !== 'number' || !Number.isInteger(scan.type)) return invalid('Unitrade returned an invalid event');
    const type = scan.type;
    if ([...ALMOST].some(([almost, step]) => step === type && types.has(almost))) continue;
    const when = readClock(scan.moment) ?? invalid('Unitrade returned an invalid event time');
    const code = String(type);
    const wording = unitradeStatusText(code);
    const reason = type === CANCELLED && typeof scan.cancellationReasonType === 'number' ? REASONS.get(scan.cancellationReasonType) : undefined;
    const description = reason ? `${wording}: ${reason}` : wording;
    const stage = unitradeCodeStage(code);
    const key = JSON.stringify([when, code]);
    if (seen.has(key)) continue;
    seen.add(key);
    events.push({ ...when, ...(description ? { description } : {}), provider_code: code, ...(stage ? { stage, stage_source: 'carrier_map' } : {}) });
  }
  // The page's first step reads the card's creation when no event of its own dates it.
  const created = types.has(AWAIT) ? null : readClock(card.createdAt);
  if (created) {
    events.push({ ...created, description: unitradeStatusText(String(AWAIT))!, provider_code: String(AWAIT), stage: 'registered', stage_source: 'carrier_map' });
  }
  if (!events.length) return invalid('Unitrade returned a parcel without events');

  // Newest first; among events dated alike, the later in the reply leads, as the page's last step does.
  const ordered = events.map((event, index) => ({ event, index }))
    .sort((a, b) => (sortKey(a.event) < sortKey(b.event) ? 1 : sortKey(a.event) > sortKey(b.event) ? -1 : b.index - a.index))
    .map(({ event }) => event);
  const final = ordered.find((event) => event.stage === 'delivered' || event.provider_code === String(CANCELLED));
  // A type the page has no words for leaves the headline to the step before it, as the page does.
  const lead = final ?? ordered.find((event) => event.stage && event.description) ?? ordered.find((event) => event.stage) ?? ordered[0]!;
  const stage = lead.stage as Stage | undefined;
  const latest = ordered[0]!;
  return {
    status: stage ? languageStageStatus(stage) : 'unknown',
    ...(stage ? { current_stage: stage, current_stage_source: 'carrier_map' } : {}),
    provider_code: lead.provider_code!,
    last_status_text: lead.description ?? null,
    last_update: latest.time ?? null,
    ...(latest.local_time ? { last_update_local: latest.local_time } : {}),
    expected_delivery: null,
    events: ordered,
  };
}
