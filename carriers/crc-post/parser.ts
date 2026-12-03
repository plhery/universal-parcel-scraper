/**
 * CRC Post's tracker. The tracking form on crcpost.it asks a Netlify function,
 * `tranquil-baklava-b3e8b0.netlify.app/.netlify/functions/tracking?barcode=`, which answers JSON. A barcode it
 * holds gets `found` true and one outcome: its wording (`esito`), its date (`data_esito`), the date the item was
 * sent (`data_accettazione`), the town and province (`localita`, `provincia`), the branch (`filiale`) and an
 * address (`indirizzo`, `cap`). A barcode it holds nothing for gets HTTP 200, `found` false and the barcode back;
 * a code it refuses gets HTTP 400 and `Barcode non valido`.
 *
 * The page shows the dates as they come. A date without an offset is kept as a wall clock.
 */
import { IndeterminateError, InvalidInputError, NoHistoryError, NotFoundError, SchemaError } from '../../core/errors/index.js';
import type { CarrierEvent, CarrierResult } from '../../core/result/index.js';
import { classifyWording, languageStageStatus, type Stage } from '../../core/status/index.js';
import type { CarrierStatusMap } from '../../core/status/statusMap.js';
import { clean } from '../../core/transport/text.js';
import { isRecord } from '../../core/types.js';

export const PROVIDER = 'CRC Post';
// The reply is a few hundred bytes.
export const CRC_POST_MAX_BYTES = 64 * 1024;
// CRC Post publishes no layout: its terms say letters and digits. The function refuses fewer than six.
const NUMBER = /^(?=[A-Z]*\d)[A-Z0-9]{6,40}$/;
// "2026-03-14", "2026-03-14 10:32:05" or an ISO time, with or without seconds, fractions and an offset.
const ISO = /^(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{2}):(\d{2})(?::(\d{2}))?(?:\.\d+)?(Z|[+-]\d{2}:?\d{2})?)?$/;
// "14/03/2026", "14-03-2026" or "14.03.2026", with or without a clock.
const DAY_FIRST = /^(\d{1,2})[/.-](\d{1,2})[/.-](\d{4})(?:,?\s+(\d{1,2})[:.](\d{2})(?:[:.](\d{2}))?)?$/;
// The page's dash for an empty field.
const EMPTY = /^[-—–]$/;

/** CRC Post's outcomes are free Italian text without codes: the shared rules stage them. */
export const statusMap: CarrierStatusMap = { stage: () => undefined, gaps: [] };

const text = (value: unknown, max: number) => {
  const cleaned = typeof value === 'string' ? clean(value, max) : '';
  return EMPTY.test(cleaned) ? '' : cleaned;
};
const pad = (value: string | number) => String(value).padStart(2, '0');

/** A CRC Post barcode, upper case and without spaces. */
export function normalizeCrcPostNumber(raw: string): string {
  const number = typeof raw === 'string' && raw.length <= 64 ? raw.toUpperCase().replace(/\s+/gu, '') : '';
  if (!NUMBER.test(number)) throw new InvalidInputError(PROVIDER, `${PROVIDER} barcodes are 6 to 40 letters and digits`);
  return number;
}

/** Whether the parts are a real calendar day and clock. */
function valid(year: number, month: number, day: number, hour = 0, minute = 0, second = 0): boolean {
  const check = new Date(Date.UTC(year, month - 1, day, hour, minute, second));
  return check.getUTCFullYear() === year && check.getUTCMonth() === month - 1 && check.getUTCDate() === day
    && check.getUTCHours() === hour && check.getUTCMinutes() === minute && second < 60;
}

/**
 * A date: an instant when it states its offset, else a wall clock, or a day alone. Undefined when the field is
 * empty, null when it is unreadable.
 */
export function readCrcPostDate(value: unknown): Pick<CarrierEvent, 'time' | 'local_time'> | null | undefined {
  if (value === null || value === undefined) return undefined;
  if (typeof value !== 'string') return null;
  const raw = text(value, 40);
  if (!raw) return undefined;
  let parts: [number, number, number, number | undefined, number | undefined, number | undefined];
  let offset: string | undefined;
  const iso = ISO.exec(raw);
  const dayFirst = iso ? null : DAY_FIRST.exec(raw);
  if (iso) {
    parts = [Number(iso[1]), Number(iso[2]), Number(iso[3]), iso[4] ? Number(iso[4]) : undefined, iso[5] ? Number(iso[5]) : undefined,
      iso[6] ? Number(iso[6]) : undefined];
    offset = iso[7];
  } else if (dayFirst) {
    parts = [Number(dayFirst[3]), Number(dayFirst[2]), Number(dayFirst[1]), dayFirst[4] ? Number(dayFirst[4]) : undefined,
      dayFirst[5] ? Number(dayFirst[5]) : undefined, dayFirst[6] ? Number(dayFirst[6]) : undefined];
  } else {
    return null;
  }
  const [year, month, day, hour, minute, second] = parts;
  if (!valid(year, month, day, hour, minute, second)) return null;
  const date = `${year}-${pad(month)}-${pad(day)}`;
  if (hour === undefined) return { local_time: date };
  const wall = `${date}T${pad(hour)}:${pad(minute!)}:${pad(second ?? 0)}`;
  if (offset) return { time: new Date(`${wall}${offset === 'Z' ? 'Z' : offset.replace(/^([+-]\d{2}):?(\d{2})$/, '$1:$2')}`).toISOString() };
  return { local_time: wall };
}

/** The date of a field, or a schema error when it is unreadable. */
function dateOf(value: unknown): Pick<CarrierEvent, 'time' | 'local_time'> | undefined {
  const when = readCrcPostDate(value);
  if (when === null) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid date`);
  return when;
}

/** The reply for one barcode: the dispatch and the outcome, with the outcome's place. */
export function parseCrcPostReply(body: string, raw: string): CarrierResult {
  const number = normalizeCrcPostNumber(raw);
  let reply: unknown;
  try {
    reply = JSON.parse(body);
  } catch {
    throw new SchemaError(PROVIDER, `${PROVIDER} returned a reply that is not JSON`);
  }
  if (!isRecord(reply) || typeof reply.found !== 'boolean') throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid reply`);
  // The reply names the barcode it read; another one is not this item's answer.
  if (reply.barcode !== undefined && reply.barcode !== null) {
    if (typeof reply.barcode !== 'string') throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid barcode`);
    if (reply.barcode.toUpperCase().replace(/\s+/gu, '') !== number) throw new IndeterminateError(PROVIDER, `${PROVIDER} answered for another barcode`);
  }
  if (!reply.found) {
    // A refusal names its reason; a plain miss is the tracker's "Spedizione non trovata".
    if (text(reply.error, 200)) throw new IndeterminateError(PROVIDER, `${PROVIDER} refused the lookup`);
    throw new NotFoundError(PROVIDER);
  }

  const outcome = text(reply.esito, 300);
  const outcomeDate = dateOf(reply.data_esito);
  const sent = dateOf(reply.data_accettazione);
  const town = text(reply.localita, 120);
  const province = text(reply.provincia, 40);
  const location = town ? (province ? `${town} (${province})` : town) : '';

  const events: CarrierEvent[] = [];
  const worded = outcome ? classifyWording(outcome, 'in_transit') : null;
  if (outcome && outcomeDate) {
    events.push({ ...outcomeDate, description: outcome, ...(location ? { location } : {}),
      ...(worded && worded.source !== 'none' ? { stage: worded.stage, stage_source: worded.source } : {}) });
  }
  if (sent) events.push({ ...sent, description: 'Accettato', stage: 'accepted', stage_source: 'carrier_map' });
  if (!events.length && !outcome) throw new NoHistoryError(PROVIDER, undefined, { reason: 'listed' });

  // The outcome comes after the dispatch: newest first, as listed. An outcome without its date is the item's
  // current state, without a clock.
  const undated = outcome && !outcomeDate;
  const latest = events[0];
  const stage: Stage | undefined = outcome ? (worded && worded.source !== 'none' ? worded.stage : undefined) : 'accepted';
  const source = outcome ? worded?.source : 'carrier_map';
  return {
    status: stage ? languageStageStatus(stage) : 'unknown',
    ...(stage ? { current_stage: stage, current_stage_source: source } : {}),
    last_status_text: outcome || latest!.description!,
    last_update: undated ? null : latest!.time ?? null,
    ...(!undated && latest!.local_time ? { last_update_local: latest!.local_time } : {}),
    expected_delivery: null,
    ...(events.length ? {} : { summary_only: true }),
    events,
  };
}
