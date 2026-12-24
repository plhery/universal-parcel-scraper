/**
 * NCS Kurir's two guest trackers. Its card tracker (`ncskurir/cardTrackingAPI`), which follows the
 * payment cards banks send through NCS, answers a waybill it holds with `code` 200 and one row a scan,
 * oldest first: the waybill, a status code, a clock `YYYY-MM-DD HH:MM:SS`, a title (`Comment`), a
 * sentence (`Description`), the regency or city of the station and, on a failed delivery or a return,
 * a reason. It answers a waybill it does not hold with `code` 400. Its page writes every clock with
 * WIB whatever the station, and a pickup row carries its day with a midnight clock.
 *
 * The rows also carry the bank that sent the card and, on a delivery, the name of whoever took it, which
 * are read. The bank's reference, which can hold the cardholder's name, the taker's relation to them, a
 * signature, a photo and coordinates are not.
 *
 * The general tracker (`ncskurir/home/ajaxTracking`) answers `code` 450 for a waybill it does not hold
 * and 451 for a number it takes for a business waybill by its shape alone, which it will not show
 * guests. Its other replies are not read here.
 */
import { ChallengeError, IndeterminateError, InvalidInputError, NotFoundError, SchemaError } from '../../core/errors/index.js';
import type { CarrierEvent, CarrierResult } from '../../core/result/index.js';
import { languageStageStatus, type Stage } from '../../core/status/index.js';
import { calendarDay } from '../../core/time/index.js';
import { clean } from '../../core/transport/text.js';
import { isRecord } from '../../core/types.js';
import { ncsStage } from './status.js';

export const PROVIDER = 'NCS Kurir';
export const CARRIER = 'ncs-courier';
// A reply with three rows is about 1.5 kB.
export const NCS_MAX_BYTES = 256 * 1024;
const MAX_ROWS = 200;
// The card tracker's waybills are twelve digits; the general tracker's numbers carry letters too.
const NUMBER = /^[A-Z0-9]{8,30}$/;
const CLOCK = /^(\d{4})-(\d{2})-(\d{2}) ([01]\d|2[0-3]):([0-5]\d):([0-5]\d)$/;
// "AWB / ReferenceNumber tidak ditemukan": the waybill or reference was not found.
const CARD_NOT_FOUND = /tidak ditemukan/i;
// Statuses whose row the page shows with its reason.
const REASONED = new Set(['UN', 'RT']);
// A bot check a host or firewall could put in place of the reply.
const CHALLENGE = /_cf_chl_opt|cf-turnstile|<title>\s*(?:Just a moment|Attention Required!|Access Denied)|awsWafCookieDomainList|g-recaptcha|h-captcha/i;

/** What the card tracker said: the parcel's history, or that it does not hold the waybill. */
export type NcsCardAnswer = { found: CarrierResult } | { found: null };

/** An NCS waybill: spaces and hyphens removed, upper-cased. */
export function normalizeNcsNumber(raw: string): string {
  const number = typeof raw === 'string' && raw.length <= 64 ? raw.normalize('NFKC').replace(/[\s-]+/g, '').toUpperCase() : '';
  if (!NUMBER.test(number)) throw new InvalidInputError(PROVIDER, `${PROVIDER} waybills are 8 to 30 letters and digits`);
  return number;
}

function json(body: string): unknown {
  try {
    return JSON.parse(body);
  } catch {
    if (CHALLENGE.test(body.slice(0, 64_000))) throw new ChallengeError(PROVIDER, `${PROVIDER} answered with a browser check`);
    throw new SchemaError(PROVIDER, `${PROVIDER} returned a reply that is not JSON`);
  }
}

/** A row's wall clock, or its day alone when the clock is midnight. */
function readClock(value: unknown): string | null {
  const match = CLOCK.exec(clean(value, 40));
  if (!match) return null;
  const year = Number(match[1]);
  const day = year >= 2001 && year <= 2100 ? calendarDay(year, Number(match[2]), Number(match[3])) : null;
  if (!day) return null;
  return match[4] === '00' && match[5] === '00' && match[6] === '00' ? day : `${day}T${match[4]}:${match[5]}:${match[6]}`;
}

function readRow(row: unknown, number: string): CarrierEvent | null {
  if (!isRecord(row)) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid row`);
  if (clean(row.AWB, 64).toUpperCase() !== number) throw new IndeterminateError(PROVIDER, `${PROVIDER} answered for another waybill`);
  const local = readClock(row.TimeStamp);
  if (!local) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid row time`);
  const code = clean(row.Status, 40);
  const sentence = clean(row.Description, 300);
  const title = clean(row.Comment, 120);
  const reason = REASONED.has(code) ? clean(row.ReasonNote, 120) : '';
  const said = sentence || (title !== '-' ? title : '');
  if (!said) return null;
  const station = clean(row.Station, 120);
  const stage = ncsStage(code);
  return {
    local_time: local,
    description: reason && reason !== '-' ? `${said} (${reason})` : said,
    ...(station && station !== '-' ? { location: station } : {}),
    ...(code ? { provider_code: code } : {}),
    ...(stage ? { stage, stage_source: 'carrier_map' } : {}),
  };
}

/** The card tracker's reply: the waybill's scans newest first, or that it does not hold the waybill. */
export function parseNcsCardReply(body: string, raw: string): NcsCardAnswer {
  const number = normalizeNcsNumber(raw);
  const reply = json(body);
  if (!isRecord(reply) || typeof reply.status !== 'boolean') throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid reply`);
  const code = Number(reply.code);
  if (reply.status === false && code === 400 && CARD_NOT_FOUND.test(clean(reply.message, 200))) return { found: null };
  if (reply.status !== true || code !== 200) throw new IndeterminateError(PROVIDER, `${PROVIDER} could not look the waybill up`);
  if (!Array.isArray(reply.data) || reply.data.length > MAX_ROWS) throw new SchemaError(PROVIDER, `${PROVIDER} returned a waybill without its rows`);
  // Its page reads an empty list as a waybill it does not hold.
  if (reply.data.length === 0) return { found: null };

  const read = reply.data.map((row, index) => ({ event: readRow(row, number), index }))
    .filter((entry): entry is { event: CarrierEvent & { local_time: string }; index: number } => entry.event !== null);
  if (read.length === 0) throw new SchemaError(PROVIDER, `${PROVIDER} returned rows without a status`);
  // Oldest first in the reply; a day alone sorts before the clocks of that day.
  read.sort((a, b) => b.event.local_time.localeCompare(a.event.local_time) || b.index - a.index);
  const events = read.map(({ event }) => event);
  const newest = events[0]!;
  const current = read.find(({ event }) => event.stage);
  const stage = current?.event.stage as Stage | undefined;
  const field = (index: number, key: string) => {
    const row = (reply.data as Record<string, unknown>[])[index]!;
    const value = clean(row[key], 120);
    return /\p{L}/u.test(value) ? value : '';
  };
  const sender = field(read[0]!.index, 'ShipperName');
  const signer = stage === 'delivered' ? field(current!.index, 'Recipient') : '';
  return {
    found: {
      status: stage ? languageStageStatus(stage) : 'unknown',
      ...(stage ? { current_stage: stage, current_stage_source: 'carrier_map' } : {}),
      last_status_text: newest.description!,
      last_update: null,
      last_update_local: newest.local_time,
      expected_delivery: null,
      destination_country: 'ID',
      ...(sender ? { sender_name: sender } : {}),
      ...(signer ? { signed_by: signer } : {}),
      events,
    },
  };
}

/**
 * The general tracker's reply once the card tracker missed the waybill: not found when it does not
 * hold it either, inconclusive when it refuses a business waybill or holds the waybill.
 */
export function parseNcsGeneralReply(body: string): never {
  const reply = json(body);
  if (!isRecord(reply)) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid reply`);
  const code = typeof reply.code === 'number' ? String(reply.code) : clean(reply.code, 10);
  if (code === '450') throw new NotFoundError(PROVIDER, `${PROVIDER} does not know this waybill`);
  if (code === '451') throw new IndeterminateError(PROVIDER, `${PROVIDER} does not show business waybills to guests`);
  throw new IndeterminateError(PROVIDER, `${PROVIDER} holds the waybill outside its card tracker, whose reply the adapter does not read`);
}
