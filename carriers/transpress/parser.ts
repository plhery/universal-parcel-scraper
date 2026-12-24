/**
 * Transpress's tracker. The tracking page at transpress.bg looks the number up on the server when it loads with
 * `?track-number=`, and writes the result into its script as `const TRACK = {…}`: the number as asked, whether the
 * shipment is delivered, and its steps oldest first, each with a code (`state`), the instant in milliseconds
 * (`ts`), the date and time on Sofia's clock, the wording (`status`), the depot (`place`) and a note
 * (`description`) that can name the courier. A number it does not hold gets no steps, and the page says the
 * shipment was not found. A delivered shipment's last step is its delivery.
 */
import { IndeterminateError, InvalidInputError, NotFoundError, SchemaError } from '../../core/errors/index.js';
import type { CarrierEvent, CarrierResult } from '../../core/result/index.js';
import { leadingScan } from '../../core/result/unstaged.js';
import { classifyWording, languageStageStatus, type Stage } from '../../core/status/index.js';
import { clean } from '../../core/transport/text.js';
import { isRecord } from '../../core/types.js';
import { statusMap, transpressCodeStage } from './status.js';

export const PROVIDER = 'Transpress';
// The page is about 60 kB.
export const TRANSPRESS_MAX_BYTES = 1024 * 1024;
const MAX_EVENTS = 300;
// The tracker's example has eight digits, and court records name six digits and a shipper's letters with digits.
const NUMBER = /^(?=[A-Z]*\d)[A-Z0-9]{5,30}$/;
const TRACK = /\bconst TRACK = (\{[^\n]*\})[ \t\r]*$/mu;
// A step's date and time on the page, "01/06/2026" and "09:58".
const DATE = /^(\d{2})\/(\d{2})\/(\d{4})$/;
const TIME = /^(\d{2}):(\d{2})$/;
// A delivery round's note, "Delivery courier: " with the courier's staff number and name.
const COURIER = /^Delivery courier:\s*(?:\d+\s+)?(\p{L}[\p{L}.'’ -]{1,79})$/iu;
// From 2000 to 2100.
const MIN_TS = 946_684_800_000;
const MAX_TS = 4_102_444_800_000;

const text = (value: unknown, max: number) => (typeof value === 'string' ? clean(value, max) : typeof value === 'number' ? String(value) : '');
const squeeze = (value: string) => value.toUpperCase().replace(/\s+/gu, '');

/** A Transpress number, upper case and without spaces. */
export function normalizeTranspressNumber(raw: string): string {
  const number = typeof raw === 'string' && raw.length <= 64 ? squeeze(raw) : '';
  if (!NUMBER.test(number)) throw new InvalidInputError(PROVIDER, `${PROVIDER} numbers are 5 to 30 letters and digits`);
  return number;
}

/** A step's clock: the instant of its `ts`, else its date and time as a wall clock. */
function stepClock(step: Record<string, unknown>): Pick<CarrierEvent, 'time' | 'local_time'> {
  if (typeof step.ts === 'number' && Number.isFinite(step.ts) && step.ts > MIN_TS && step.ts < MAX_TS) return { time: new Date(step.ts).toISOString() };
  const date = DATE.exec(text(step.date, 20));
  const time = TIME.exec(text(step.time, 20));
  if (date && time) {
    const [, day, month, year] = date as unknown as [string, string, string, string];
    const [, hour, minute] = time as unknown as [string, string, string];
    const check = new Date(Date.UTC(+year, +month - 1, +day, +hour, +minute));
    if (check.getUTCMonth() === +month - 1 && check.getUTCDate() === +day && check.getUTCHours() === +hour && +minute < 60) {
      return { local_time: `${year}-${month}-${day}T${hour}:${minute}:00` };
    }
  }
  throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid step time`);
}

const sortKey = (event: CarrierEvent) => event.time ?? event.local_time!;

/** The page's shipment: its steps newest first, staged by their codes, else their wording, and its delivery. */
export function parseTranspressPage(html: string, raw: string): CarrierResult {
  const number = normalizeTranspressNumber(raw);
  const script = TRACK.exec(html);
  if (!script) throw new SchemaError(PROVIDER, `${PROVIDER} returned a page without the tracking result`);
  let track: unknown;
  try {
    track = JSON.parse(script[1]!);
  } catch {
    throw new SchemaError(PROVIDER, `${PROVIDER} returned an unreadable tracking result`);
  }
  if (!isRecord(track) || !Array.isArray(track.steps) || track.steps.length > MAX_EVENTS) {
    throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid tracking result`);
  }
  // The page echoes the number it looked up; another one, or none, does not answer for this number.
  if (squeeze(text(track.number, 64)) !== number) throw new IndeterminateError(PROVIDER, `${PROVIDER} answered for another number`);
  const steps = track.steps as unknown[];
  if (!steps.length) throw new NotFoundError(PROVIDER);

  const seen = new Set<string>();
  const events: CarrierEvent[] = [];
  // The courier of the newest delivery round, from a step's note, which the page shows in place of the depot. A new round
  // whose note names nobody has none.
  let courier: string | undefined;
  // The page's last step is the delivery when the shipment is delivered.
  let last: CarrierEvent | undefined;
  for (const [index, step] of steps.entries()) {
    if (!isRecord(step)) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid step`);
    const description = text(step.status, 300);
    if (!description) continue;
    const clock = stepClock(step);
    const code = text(step.state, 20);
    const location = text(step.place, 160);
    const key = JSON.stringify([clock, code, description, location]);
    if (seen.has(key)) continue;
    seen.add(key);
    const coded = code ? transpressCodeStage(code) : undefined;
    const worded = coded ? undefined : classifyWording(description, 'in_transit');
    const event: CarrierEvent = { ...clock, description, ...(location ? { location } : {}), ...(code ? { provider_code: code } : {}),
      ...(coded ? { stage: coded, stage_source: 'carrier_map' as const }
        : worded && worded.source !== 'none' ? { stage: worded.stage, stage_source: worded.source } : {}) };
    events.push(event);
    if (event.stage === 'out_for_delivery') courier = undefined;
    courier = COURIER.exec(text(step.description, 200))?.[1]?.trim() ?? courier;
    if (index === steps.length - 1) last = event;
  }
  if (!events.length) throw new SchemaError(PROVIDER, `${PROVIDER} returned steps without wording`);
  const delivered = track.delivered === true;
  if (delivered && last && !last.stage) Object.assign(last, { stage: 'delivered', stage_source: 'carrier_map' });

  // Newest first; steps at the same instant read the page's later step first.
  events.reverse().sort((a, b) => (sortKey(a) < sortKey(b) ? 1 : sortKey(a) > sortKey(b) ? -1 : 0));
  const latest = events[0]!;
  const lead = delivered ? undefined : leadingScan(events, statusMap);
  const stage: Stage | undefined = delivered ? 'delivered' : (lead?.stage as Stage | undefined);
  return {
    status: stage ? languageStageStatus(stage) : 'unknown',
    ...(stage ? { current_stage: stage, current_stage_source: lead?.stage_source ?? 'carrier_map' } : {}),
    last_status_text: latest.description!,
    last_update: latest.time ?? null,
    ...(latest.local_time ? { last_update_local: latest.local_time } : {}),
    expected_delivery: null,
    ...(courier && (stage === 'out_for_delivery' || stage === 'failed_attempt' || stage === 'delivered') ? { courier_name: courier } : {}),
    events,
  };
}
