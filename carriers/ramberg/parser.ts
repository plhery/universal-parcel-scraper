/**
 * Ramberg's tracker. The tracking page at ramberg.no posts a waybill number (`sendnummer`) or a parcel number
 * (`kollinummer`) to `tracking.php` in the site's theme, which answers JSON: the numbers asked for
 * (`inp_sndnr`, `inp_kllnr`), an error (`errMsg`, empty for a shipment it holds), the sender and recipient
 * with their addresses, the order's department, number, date, weight, volume and parcel count, the delivery
 * receipt (`kvittert` with `kvDato` and `kvTid`), the expected delivery (`etaDt`), proof-of-delivery links
 * and the scans (`trackTraceEvents`: `dato`, `tid`, `tekst`). A number it does not hold gets the error
 * "Finner ikke sending <number>" or "Finner ikke kolli <number>".
 *
 * The page shows a scan's date and time as they come, without a zone: a wall clock.
 */
import { IndeterminateError, InvalidInputError, NoHistoryError, NotFoundError, SchemaError } from '../../core/errors/index.js';
import type { CarrierEvent, CarrierResult } from '../../core/result/index.js';
import { leadingScan } from '../../core/result/unstaged.js';
import { classifyWording, languageStageStatus, type Stage } from '../../core/status/index.js';
import type { CarrierStatusMap } from '../../core/status/statusMap.js';
import { clean, textFromHtml } from '../../core/transport/text.js';
import { isRecord } from '../../core/types.js';

export const PROVIDER = 'Ramberg';
// A shipment's reply is a few kilobytes.
export const RAMBERG_MAX_BYTES = 256 * 1024;
const MAX_EVENTS = 300;
// Ramberg publishes no layout: 4 to 40 letters and digits, with a digit.
const NUMBER = /^(?=[A-Z]*\d)[A-Z0-9]{4,40}$/;
// An SSCC, with or without its 00, is a parcel number; any other number a waybill number.
const SSCC = /^(?:00)?\d{18}$/;
// "14.03.2026" or "2026-03-14", and "10:32" or "10:32:05".
const NORWEGIAN_DATE = /^(\d{2})\.(\d{2})\.(\d{4})$/;
const ISO_DATE = /^(\d{4})-(\d{2})-(\d{2})$/;
const TIME = /^(\d{2}):(\d{2})(?::(\d{2}))?$/;
const NOT_FOUND = /^Finner ikke (?:sending|kolli)\b/i;

/** Ramberg's scans are free text without codes: the shared rules stage them. */
export const statusMap: CarrierStatusMap = { stage: () => undefined, gaps: [] };

/** The number as the tracking page's form takes it, and the field it goes in. */
export interface RambergQuery {
  readonly field: 'sendnummer' | 'kollinummer';
  readonly number: string;
}

/** A Ramberg number, upper case and without spaces: an SSCC goes in the parcel field, any other in the waybill field. */
export function rambergQuery(raw: string): RambergQuery {
  const number = typeof raw === 'string' && raw.length <= 64 ? raw.toUpperCase().replace(/\s+/gu, '') : '';
  if (!NUMBER.test(number)) throw new InvalidInputError(PROVIDER, `${PROVIDER} numbers are 4 to 40 letters and digits`);
  return { field: SSCC.test(number) ? 'kollinummer' : 'sendnummer', number };
}

/** A date as `YYYY-MM-DD`, checked as a real date, from either form the tracker may write. */
function readDate(value: string): string | null {
  const norwegian = NORWEGIAN_DATE.exec(value);
  const parts = norwegian ? [norwegian[3]!, norwegian[2]!, norwegian[1]!] : ISO_DATE.exec(value)?.slice(1, 4);
  if (!parts) return null;
  const [year, month, day] = parts.map(Number) as [number, number, number];
  const check = new Date(Date.UTC(year, month - 1, day));
  if (check.getUTCMonth() !== month - 1 || check.getUTCDate() !== day) return null;
  return parts.join('-');
}

/** A scan's wall clock from its date and time; a date without a time stays a date. */
function readClock(date: unknown, time: unknown): string | null {
  const day = readDate(clean(date, 20));
  if (!day) return null;
  const clock = clean(time, 20);
  if (!clock) return day;
  const hours = TIME.exec(clock);
  if (!hours || Number(hours[1]) > 23 || Number(hours[2]) > 59 || Number(hours[3] ?? 0) > 59) return null;
  return `${day}T${hours[1]}:${hours[2]}:${hours[3] ?? '00'}`;
}

/** The sender, the recipient with the street, then the postcode and town, and who signed a dated receipt. */
function parties(reply: Record<string, unknown>, receipted: boolean): Pick<CarrierResult, 'sender_name' | 'receiver_name' | 'receiver_address' | 'signed_by'> {
  const sender = textFromHtml(reply.avsender, 160);
  const receiver = textFromHtml(reply.mottaker, 160);
  const address = [textFromHtml(reply.mottAdr1, 200), textFromHtml(reply.mottAdr3, 120)].filter(Boolean).join('\n');
  const signer = receipted ? textFromHtml(reply.kvittert, 160) : '';
  return { ...(sender ? { sender_name: sender } : {}), ...(receiver ? { receiver_name: receiver } : {}),
    ...(address ? { receiver_address: address } : {}), ...(/\p{L}/u.test(signer) ? { signed_by: signer } : {}) };
}

/** Whether the tracker's echo is the number asked for; a parcel number may come back with its 00. */
function echoes(reply: Record<string, unknown>, query: RambergQuery): boolean {
  const echoed = clean(query.field === 'sendnummer' ? reply.inp_sndnr : reply.inp_kllnr, 64).toUpperCase().replace(/\s+/gu, '');
  return echoed === query.number || (query.field === 'kollinummer' && echoed === `00${query.number}`);
}

/**
 * The shipment's reply: its scans newest first, staged by the shared wording rules, and a dated delivery
 * receipt as the delivery. The sender, the recipient, the signatory, the order's details and the
 * proof-of-delivery links stay out.
 */
export function parseRambergReply(body: string, raw: string): CarrierResult {
  const query = rambergQuery(raw);
  let reply: unknown;
  try {
    reply = JSON.parse(body);
  } catch {
    throw new SchemaError(PROVIDER, `${PROVIDER} returned a reply that is not JSON`);
  }
  if (!isRecord(reply) || typeof reply.errMsg !== 'string') throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid reply`);
  if (!echoes(reply, query)) throw new IndeterminateError(PROVIDER, `${PROVIDER} answered for another number`);
  const error = clean(reply.errMsg, 300);
  if (error) {
    if (NOT_FOUND.test(error)) throw new NotFoundError(PROVIDER);
    throw new IndeterminateError(PROVIDER, `${PROVIDER} refused the lookup`);
  }
  const scans = reply.trackTraceEvents ?? [];
  if (!Array.isArray(scans) || scans.length > MAX_EVENTS) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid list of scans`);

  const seen = new Set<string>();
  const events: CarrierEvent[] = [];
  for (const scan of scans as unknown[]) {
    if (!isRecord(scan)) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid scan`);
    const description = textFromHtml(scan.tekst, 300);
    if (!description) continue;
    const clock = readClock(scan.dato, scan.tid);
    if (!clock) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid scan time`);
    const key = JSON.stringify([clock, description]);
    if (seen.has(key)) continue;
    seen.add(key);
    const worded = classifyWording(description, 'in_transit');
    events.push({ local_time: clock, description, ...(worded.source !== 'none' ? { stage: worded.stage, stage_source: worded.source } : {}) });
  }
  if (!events.length) throw new NoHistoryError(PROVIDER, undefined, { reason: 'listed' });

  // Newest first; the page lists them oldest first, so the reply's later scan wins a tie.
  events.reverse();
  events.sort((a, b) => (a.local_time! < b.local_time! ? 1 : a.local_time! > b.local_time! ? -1 : 0));
  const latest = events[0]!;
  // The page shows a dated delivery receipt under "Kvittering mottatt".
  const receipt = readDate(clean(reply.kvDato, 20));
  const lead = leadingScan(events, statusMap);
  const stage: Stage | undefined = receipt ? 'delivered' : lead?.stage as Stage | undefined;
  const eta = readDate(clean(reply.etaDt, 20).split(/[ T]/u)[0] ?? '');
  return {
    status: stage ? languageStageStatus(stage) : 'unknown',
    ...(stage ? { current_stage: stage, current_stage_source: receipt ? 'carrier_map' : lead!.stage_source ?? 'carrier_map' } : {}),
    last_status_text: latest.description!,
    last_update: null,
    last_update_local: latest.local_time!,
    expected_delivery: receipt ? null : eta,
    ...parties(reply, receipt !== null),
    events,
  };
}
