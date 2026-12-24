/**
 * Infotec Servizi's tracker. Its tracking page asks `tracking_proxy.php?ID=<number>` on infotecservizi.it, which
 * answers `0` for a number its system does not hold (the page then offers Poste Italiane's search), `error` with a
 * message when it refuses the lookup, or the item as `PRODOTTO`: its code (`CodiceProdotto`), the recipient, the
 * movements (`ListaMovimenti.Movimento`, a list or a single movement) and a link to the delivery certificate.
 * A movement has its date (`Data`), its time (`Ora`, `nd` when not known), its wording (`Descrizione`) and the
 * coordinates of the scan (`Coordinate`, `lat;lng`).
 *
 * The page shows the date and time as they come, without a zone, so a movement keeps them as a wall clock, its
 * date alone when the time is `nd`. The coordinates and the certificate are not read.
 */
import { ChallengeError, IndeterminateError, InvalidInputError, NoHistoryError, NotFoundError, SchemaError, TransportError } from '../../core/errors/index.js';
import type { CarrierEvent, CarrierResult } from '../../core/result/index.js';
import { leadingScan } from '../../core/result/unstaged.js';
import { classifyWording, languageStageStatus, type Stage } from '../../core/status/index.js';
import type { CarrierStatusMap } from '../../core/status/statusMap.js';
import { clean } from '../../core/transport/text.js';
import { isRecord } from '../../core/types.js';

export const PROVIDER = 'Infotec Servizi';
export const INFOTEC_MAX_BYTES = 512 * 1024;
const MAX_EVENTS = 300;
// The tracking form keeps letters, digits, spaces and . - / : and asks for at least seven characters once the
// separators are removed; its field takes thirty.
const SEPARATORS = /[\s.\-/:]+/gu;
const NUMBER = /^[A-Z0-9]{7,30}$/;
// A code the reply gives back that reads as a number: seven or more letters and digits with a digit.
const ECHO = /^(?=[A-Z]*\d)[A-Z0-9]{7,40}$/;
// The movement's date, day first as an Italian page writes it or year first, with or without a time after it.
const DAY_FIRST = /^(\d{1,2})[/.-](\d{1,2})[/.-](\d{4})(?:[ T,]+(\d{1,2})[:.](\d{2})(?:[:.](\d{2}))?)?$/;
const YEAR_FIRST = /^(\d{4})[/.-](\d{1,2})[/.-](\d{1,2})(?:[ T]+(\d{1,2}):(\d{2})(?::(\d{2}))?(?:\.\d+)?)?$/;
const TIME = /^(\d{1,2})[:.](\d{2})(?:[:.](\d{2}))?$/;
// What the page and its service write for a time or a date they do not know.
const UNKNOWN = /^(?:nd|n\.d\.?|n\/d|-)?$/i;
// Aruba's web application firewall stands in front of the site; its block page, or another bot check.
const CHALLENGE = /captcha|challenge|verifica|verify|access denied|request rejected|\bwaf\b/i;

/** Infotec's movements are free Italian text, without codes: the shared rules stage them. */
export const statusMap: CarrierStatusMap = { stage: () => undefined, gaps: [] };

const text = (value: unknown, max: number) => (typeof value === 'string' ? clean(value, max) : typeof value === 'number' ? String(value) : '');
const pad = (part: number) => String(part).padStart(2, '0');

/** An Infotec number as its tracking form takes it, upper case and without spaces or separators. */
export function normalizeInfotecNumber(raw: string): string {
  const number = typeof raw === 'string' && raw.length <= 64 ? raw.toUpperCase().replace(SEPARATORS, '') : '';
  if (!NUMBER.test(number)) throw new InvalidInputError(PROVIDER, `${PROVIDER} numbers are 7 to 30 letters and digits`);
  return number;
}

/** A day and time checked as real, as a wall clock; the day alone when the time is not given. */
function wall(year: number, month: number, day: number, time: [number, number, number] | null): string | null {
  const [hour, minute, second] = time ?? [0, 0, 0];
  const check = new Date(Date.UTC(year, month - 1, day, hour, minute, second));
  if (check.getUTCFullYear() !== year || check.getUTCMonth() !== month - 1 || check.getUTCDate() !== day
    || check.getUTCHours() !== hour || check.getUTCMinutes() !== minute || check.getUTCSeconds() !== second) return null;
  const date = `${year}-${pad(month)}-${pad(day)}`;
  return time ? `${date}T${pad(hour)}:${pad(minute)}:${pad(second)}` : date;
}

/**
 * A movement's wall clock from its `Data` and `Ora`: `undefined` when it gives no date, `null` when it cannot be
 * read. A time in `Data` counts only when `Ora` gives none and it is not midnight, the time a date alone carries.
 */
function readClock(dateValue: unknown, timeValue: unknown): string | null | undefined {
  const date = text(dateValue, 40);
  if (UNKNOWN.test(date)) return undefined;
  const dayFirst = DAY_FIRST.exec(date);
  const yearFirst = dayFirst ? null : YEAR_FIRST.exec(date);
  if (!dayFirst && !yearFirst) return null;
  const [year, month, day] = (dayFirst ? [dayFirst[3], dayFirst[2], dayFirst[1]] : [yearFirst![1], yearFirst![2], yearFirst![3]]).map(Number) as
    [number, number, number];
  const [hourText, minuteText, secondText] = (dayFirst ?? yearFirst)!.slice(4, 7);
  const ora = text(timeValue, 20);
  const given = TIME.exec(ora);
  if (!given && !UNKNOWN.test(ora)) return null;
  const inDate: [number, number, number] | null = hourText ? [Number(hourText), Number(minuteText), Number(secondText ?? 0)] : null;
  const time: [number, number, number] | null = given ? [Number(given[1]), Number(given[2]), Number(given[3] ?? 0)]
    : inDate && inDate.some(Boolean) ? inDate : null;
  return wall(year, month, day, time);
}

/** Whether a web page came back in place of the service's reply: a firewall or a host's error page. */
function blockPage(body: string): never {
  if (CHALLENGE.test(body.slice(0, 8192))) throw new ChallengeError(PROVIDER, `${PROVIDER} answered with a block page`);
  throw new TransportError(PROVIDER, `${PROVIDER} answered with a web page instead of its reply`);
}

/** The item's movements, newest first, staged by the shared wording rules. */
export function parseInfotecReply(body: string, raw: string): CarrierResult {
  const number = normalizeInfotecNumber(raw);
  const trimmed = body.trim();
  if (trimmed === '0') throw new NotFoundError(PROVIDER);
  if (trimmed.startsWith('<')) blockPage(trimmed);
  let reply: unknown;
  try {
    reply = JSON.parse(trimmed);
  } catch {
    throw new SchemaError(PROVIDER, `${PROVIDER} returned a reply that is not JSON`);
  }
  if (!isRecord(reply)) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid reply`);
  if (reply.error !== undefined && reply.error !== null && reply.error !== '') {
    throw new IndeterminateError(PROVIDER, `${PROVIDER} refused the lookup`);
  }
  const item = reply.PRODOTTO;
  if (!isRecord(item)) throw new SchemaError(PROVIDER, `${PROVIDER} returned a reply without the item`);
  // The item's code, when it reads as a number, binds the reply to the number asked.
  const code = text(item.CodiceProdotto, 64).toUpperCase().replace(SEPARATORS, '');
  if (ECHO.test(code) && code !== number) throw new IndeterminateError(PROVIDER, `${PROVIDER} answered for another item`);

  const list = item.ListaMovimenti ?? null;
  if (list !== null && list !== '' && !isRecord(list)) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid list of movements`);
  const movements = isRecord(list) && list.Movimento !== '' ? list.Movimento ?? [] : [];
  const scans = Array.isArray(movements) ? movements : [movements];
  if (scans.length > MAX_EVENTS) throw new SchemaError(PROVIDER, `${PROVIDER} returned too many movements`);

  const seen = new Set<string>();
  const events: CarrierEvent[] = [];
  let undated = 0;
  for (const scan of scans) {
    if (!isRecord(scan)) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid movement`);
    const description = text(scan.Descrizione, 300);
    if (!description) continue;
    const local = readClock(scan.Data, scan.Ora);
    if (local === null) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid movement time`);
    if (local === undefined) {
      undated += 1;
      continue;
    }
    const key = JSON.stringify([local, description]);
    if (seen.has(key)) continue;
    seen.add(key);
    const worded = classifyWording(description, 'in_transit');
    events.push({ local_time: local, description, ...(worded.source !== 'none' ? { stage: worded.stage, stage_source: worded.source } : {}) });
  }
  if (!events.length) {
    if (undated) throw new SchemaError(PROVIDER, `${PROVIDER} returned movements without a date`);
    throw new NoHistoryError(PROVIDER, undefined, { reason: 'listed' });
  }

  // Newest first; the reply's own order breaks ties.
  events.sort((a, b) => (a.local_time! < b.local_time! ? 1 : a.local_time! > b.local_time! ? -1 : 0));
  const latest = events[0]!;
  const lead = leadingScan(events, statusMap);
  const stage = lead?.stage as Stage | undefined;
  const recipient = text(item.Destinatario, 160);
  return {
    status: stage ? languageStageStatus(stage) : 'unknown',
    ...(stage ? { current_stage: stage, current_stage_source: lead!.stage_source ?? 'carrier_map' } : {}),
    last_status_text: latest.description!,
    last_update: null,
    last_update_local: latest.local_time!,
    expected_delivery: null,
    ...(recipient ? { receiver_name: recipient } : {}),
    events,
  };
}
