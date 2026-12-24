/**
 * Citytrans's tracker. The "Sendungsverfolgung" bar on citytrans.ch posts the number as `data`, with the
 * `action` `get_data`, to the site's WordPress handler (`/wp-admin/admin-ajax.php`). The handler relays
 * Citytrans's tracking service: its reply is JSON with the service's `statusCode` and its `body` as JSON
 * text. A shipment's body names its three numbers (`RefNr`, `LiefNr`, `ERPAUFTNR`), its loading and
 * delivery places (`LoadAddress`, `DeliveryAddress`), the loading and delivery windows (`LoadDate`,
 * `DeliveryDate`, each `From` and `To`) and its statuses (`Status`: `TimeStamp`, and `Description` by
 * language, of which the page shows `DE`). A number the service does not hold gets an empty body, `{}`,
 * and the page shows nothing.
 *
 * The page reads the times as the browser's own clock: a time without an offset is a wall clock.
 */
import { ChallengeError, IndeterminateError, InvalidInputError, NoHistoryError, NotFoundError, RateLimitedError, SchemaError,
  TransportError } from '../../core/errors/index.js';
import type { CarrierEvent, CarrierResult } from '../../core/result/index.js';
import { leadingScan } from '../../core/result/unstaged.js';
import { windowEstimate } from '../../core/result/window.js';
import { classifyWording, languageStageStatus, type Stage } from '../../core/status/index.js';
import type { CarrierStatusMap } from '../../core/status/statusMap.js';
import { clean } from '../../core/transport/text.js';
import { isRecord } from '../../core/types.js';

export const PROVIDER = 'Citytrans';
// A shipment's reply is a few kilobytes.
export const CITYTRANS_MAX_BYTES = 256 * 1024;
const MAX_EVENTS = 200;
// Citytrans publishes no layout for its reference, delivery-note and order numbers: 4 to 40 letters, digits and
// hyphens, with a digit.
const NUMBER = /^(?=[A-Z-]*\d)[A-Z0-9-]{4,40}$/;
// "2026-03-12T07:45:00", seconds, fractions and an offset optional.
const CLOCK = /^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})(?::(\d{2})(?:\.\d+)?)?(Z|[+-]\d{2}:?\d{2})?$/;
const CHALLENGE = /_cf_chl_opt|cf-turnstile|<title>\s*Just a moment|captcha-delivery|awswaf|sgcaptcha/i;
// The shipment's three numbers, any of which the tracker finds it by.
const NUMBER_FIELDS = ['RefNr', 'LiefNr', 'ERPAUFTNR'] as const;

/** Citytrans's statuses are free text without codes: the shared rules stage them. */
export const statusMap: CarrierStatusMap = { stage: () => undefined, gaps: [] };

const squeeze = (value: string) => value.toUpperCase().replace(/\s+/gu, '');
const text = (value: unknown, max: number) => (typeof value === 'string' ? clean(value, max) : '');

/** A Citytrans number, upper case and without spaces. */
export function normalizeCitytransNumber(raw: string): string {
  const number = typeof raw === 'string' && raw.length <= 64 ? squeeze(raw) : '';
  if (!NUMBER.test(number)) throw new InvalidInputError(PROVIDER, `${PROVIDER} numbers are 4 to 40 letters, digits and hyphens`);
  return number;
}

function json(body: string, what: string): unknown {
  try {
    return JSON.parse(body);
  } catch {
    throw new SchemaError(PROVIDER, `${PROVIDER} returned ${what} that is not JSON`);
  }
}

/** A status's time: an instant when it states its offset, else a wall clock, checked as a real date and time. */
function readClock(value: unknown): Pick<CarrierEvent, 'time' | 'local_time'> {
  const match = CLOCK.exec(text(value, 40));
  if (!match) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid status time`);
  const [year, month, day, hour, minute] = match.slice(1, 6).map(Number) as [number, number, number, number, number];
  const check = new Date(Date.UTC(year, month - 1, day, hour, minute));
  if (check.getUTCMonth() !== month - 1 || check.getUTCDate() !== day || check.getUTCHours() !== hour || check.getUTCMinutes() !== minute) {
    throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid status time`);
  }
  const wall = `${match[1]}-${match[2]}-${match[3]}T${match[4]}:${match[5]}:${match[6] ?? '00'}`;
  if (!match[7]) return { local_time: wall };
  const offset = match[7] === 'Z' ? 'Z' : match[7].replace(/^([+-]\d{2}):?(\d{2})$/, '$1:$2');
  return { time: new Date(`${wall}${offset}`).toISOString() };
}

/** A status's wording: German, as the page shows it, else the first language the reply gives. */
function wording(value: unknown): string {
  if (value === null || value === undefined) return '';
  if (!isRecord(value)) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid status description`);
  const german = text(value.DE, 300);
  if (german) return german;
  for (const other of Object.values(value)) {
    const worded = text(other, 300);
    if (worded) return worded;
  }
  return '';
}

/** Where the shipment goes: its street, then its postcode and town. The recipient's name is not in the reply. */
function addressOf(value: unknown): string {
  if (!isRecord(value)) return '';
  const part = (field: unknown, max: number) => (typeof field === 'number' ? String(field) : text(field, max));
  return [part(value.Strasse, 120), [part(value.Plz, 12), part(value.Ort, 80)].filter(Boolean).join(' ')].filter(Boolean).join('\n');
}

/** One of the shipment's numbers, as the reply gives it, text or a number. */
function shipmentNumber(value: unknown): string {
  if (typeof value === 'number' && Number.isSafeInteger(value) && value >= 0) return String(value);
  return typeof value === 'string' ? squeeze(value) : '';
}

/**
 * The handler's reply for one number: the shipment's statuses newest first, staged by their wording, and its
 * delivery window while it is not delivered, and its delivery address. The reply must name the number among the shipment's three.
 */
export function parseCitytransReply(body: string, raw: string): CarrierResult {
  const number = normalizeCitytransNumber(raw);
  if (CHALLENGE.test(body.slice(0, 64_000))) throw new ChallengeError(PROVIDER, `${PROVIDER} answered with a browser check`);
  const envelope = json(body, 'a reply');
  // WordPress answers 0 to an action it does not know and -1 to a refused request.
  if (envelope === 0 || envelope === -1) throw new IndeterminateError(PROVIDER, `${PROVIDER} refused the lookup`);
  if (!isRecord(envelope) || typeof envelope.statusCode !== 'number' || typeof envelope.body !== 'string') {
    throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid reply`);
  }
  // The service's own status: a throttle, an unavailable service, or a refusal, never a missing shipment.
  if (envelope.statusCode === 429) throw new RateLimitedError(PROVIDER);
  if (envelope.statusCode >= 500) {
    throw new TransportError(PROVIDER, `${PROVIDER} tracking service is unavailable`, { status: envelope.statusCode });
  }
  if (envelope.statusCode !== 200) throw new IndeterminateError(PROVIDER, `${PROVIDER} refused the lookup`, { status: envelope.statusCode });
  const shipment = json(envelope.body, 'a shipment');
  if (!isRecord(shipment)) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid shipment`);
  if (!Object.keys(shipment).length) throw new NotFoundError(PROVIDER);
  const numbers = NUMBER_FIELDS.map((field) => shipmentNumber(shipment[field])).filter(Boolean);
  if (!numbers.length) throw new SchemaError(PROVIDER, `${PROVIDER} returned a shipment without its numbers`);
  if (!numbers.includes(number)) throw new IndeterminateError(PROVIDER, `${PROVIDER} answered for another shipment`);

  const statuses = shipment.Status ?? [];
  if (!Array.isArray(statuses) || statuses.length > MAX_EVENTS) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid list of statuses`);
  const seen = new Set<string>();
  const events: CarrierEvent[] = [];
  for (const status of statuses) {
    if (!isRecord(status)) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid status`);
    const description = wording(status.Description);
    if (!description) continue;
    const when = readClock(status.TimeStamp);
    const key = JSON.stringify([when, description]);
    if (seen.has(key)) continue;
    seen.add(key);
    const worded = classifyWording(description, 'in_transit');
    events.push({ ...when, description, ...(worded.source !== 'none' ? { stage: worded.stage, stage_source: worded.source } : {}) });
  }
  if (!events.length) throw new NoHistoryError(PROVIDER, undefined, { reason: 'listed' });

  // Newest first; statuses at the same time keep the reply's order.
  const sortKey = (event: CarrierEvent) => event.time ?? event.local_time!;
  events.sort((a, b) => (sortKey(a) < sortKey(b) ? 1 : sortKey(a) > sortKey(b) ? -1 : 0));
  const latest = events[0]!;
  const lead = leadingScan(events, statusMap);
  const stage = lead?.stage as Stage | undefined;
  const window = isRecord(shipment.DeliveryDate) && stage !== 'delivered'
    ? windowEstimate(shipment.DeliveryDate.From, shipment.DeliveryDate.To)
    : { expected_delivery: null };
  const address = addressOf(shipment.DeliveryAddress);
  return {
    status: stage ? languageStageStatus(stage) : 'unknown',
    ...(stage ? { current_stage: stage, current_stage_source: lead!.stage_source ?? 'carrier_map' } : {}),
    last_status_text: latest.description!,
    last_update: latest.time ?? null,
    ...(latest.local_time ? { last_update_local: latest.local_time } : {}),
    ...window,
    ...(address ? { receiver_address: address } : {}),
    events,
  };
}
