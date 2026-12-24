/**
 * Ziegler's Easytrack. The details page posts the number as `easy-ku`, with that day's key, to
 * `lib-php/get-details-envoi.php`, which answers JSON: `statut` OK with the shipment in `tabEnvoi`, or
 * NOT-FOUND, ERROR or NO-CONNECT. The shipment's scans are `tabTracking`, each with its time as the page
 * shows it (`dateEvt`), its situation and justification codes (`codeSitu`, `codeJust`) and wording
 * (`descr`). `dateArrPrev` is the estimated delivery date and `eventCancel` the notice of a cancelled
 * shipment.
 *
 * The page shows a scan's time as the reply gives it, without a zone, so it is kept as a wall clock.
 * Dornach, which runs Easytrack, gives dates day first (dd/mm/yyyy) in its Easytrack webhook
 * documentation. The parties' names and places, which the reply gives only with the recipient's
 * postcode, the scans' comments, the delivering agency, the map's points, the references, the
 * documents and the invoices are not read.
 */
import { ChallengeError, IndeterminateError, InvalidInputError, NoHistoryError, NotFoundError, SchemaError, TransportError } from '../../core/errors/index.js';
import type { CarrierEvent, CarrierResult } from '../../core/result/index.js';
import { leadingScan } from '../../core/result/unstaged.js';
import { languageStageStatus, type Stage } from '../../core/status/index.js';
import { cleanScalar, textFromHtml } from '../../core/transport/text.js';
import { isRecord } from '../../core/types.js';
import { statusMap, zieglerCode, zieglerStage } from './status.js';

export const PROVIDER = 'Ziegler';
// A shipment's reply is a few kilobytes.
export const ZIEGLER_MAX_BYTES = 512 * 1024;
const MAX_EVENTS = 300;
// Eleven digits, the shipment's number, then eight letters or digits: nineteen in all, as Easytrack's form asks.
const NUMBER = /^\d{11}[A-Za-z0-9]{8}$/;
// "03/12/2026 14:05", "03.12.2026 à 14h05:09", "03/12/26 14:05" or a date alone, day first.
const DAY_FIRST = /^(\d{1,2})[/.-](\d{1,2})[/.-](\d{4}|\d{2})(?:(?:\s*(?:à|at|-|,)\s*|\s+|T)(\d{1,2})[:hH](\d{2})(?::(\d{2}))?)?$/iu;
// "2026-12-03 14:05:09" or an ISO time, with or without seconds, fractions and an offset, or a date alone.
const ISO = /^(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{2}):(\d{2})(?::(\d{2}))?(?:\.\d+)?(Z|[+-]\d{2}:?\d{2})?)?$/;
// Imperva's block and challenge pages, which front Easytrack.
const CHALLENGE = /_Incapsula_Resource|Incapsula incident|Request unsuccessful|_cf_chl_opt|cf-turnstile|<title>\s*(?:Just a moment|Access Denied|Attention Required)/i;
// A failure page of the tracker's database or PHP, in English or French.
const BROKEN = /database|base de donn[ée]es|\bBDD\b|SQLSTATE|mysqli?|odbc|Fatal error|#PHP/i;
const CODE = /^[A-Z0-9]{2,6}$/;

const code = (value: unknown) => {
  const text = cleanScalar(value, 12).toUpperCase();
  return CODE.test(text) ? text : '';
};

/** An Easytrack number without spaces, as its form takes it. */
export function normalizeZieglerNumber(raw: string): string {
  const number = typeof raw === 'string' && raw.length <= 64 ? raw.replace(/\s+/gu, '') : '';
  if (!NUMBER.test(number)) throw new InvalidInputError(PROVIDER, `${PROVIDER} tracking numbers are eleven digits and eight letters or digits`);
  return number;
}

const pad = (value: number) => String(value).padStart(2, '0');

/** A date and an optional time of day, checked as real ones: the wall clock, or the date alone. */
function wall(year: number, month: number, day: number, hour?: number, minute?: number, second = 0): string | null {
  const check = new Date(Date.UTC(year, month - 1, day));
  if (check.getUTCFullYear() !== year || check.getUTCMonth() !== month - 1 || check.getUTCDate() !== day) return null;
  const date = `${year}-${pad(month)}-${pad(day)}`;
  if (hour === undefined || minute === undefined) return date;
  if (hour > 23 || minute > 59 || second > 59) return null;
  return `${date}T${pad(hour)}:${pad(minute)}:${pad(second)}`;
}

/** A time as the reply gives it: an instant when it states its offset, else a wall clock or a date. */
function readClock(value: unknown): Pick<CarrierEvent, 'time' | 'local_time'> | null {
  const text = textFromHtml(value, 40);
  const day = DAY_FIRST.exec(text);
  if (day) {
    const year = day[3]!.length === 2 ? 2000 + Number(day[3]) : Number(day[3]);
    const local = wall(year, Number(day[2]), Number(day[1]), day[4] === undefined ? undefined : Number(day[4]),
      day[5] === undefined ? undefined : Number(day[5]), Number(day[6] ?? 0));
    return local ? { local_time: local } : null;
  }
  const iso = ISO.exec(text);
  if (!iso) return null;
  const local = wall(Number(iso[1]), Number(iso[2]), Number(iso[3]), iso[4] === undefined ? undefined : Number(iso[4]),
    iso[5] === undefined ? undefined : Number(iso[5]), Number(iso[6] ?? 0));
  if (!local) return null;
  if (iso[7] && local.includes('T')) {
    const offset = iso[7] === 'Z' ? 'Z' : iso[7].replace(/^([+-]\d{2}):?(\d{2})$/, '$1:$2');
    return { time: new Date(`${local}${offset}`).toISOString() };
  }
  return { local_time: local };
}

/** The estimated delivery date, or null when the reply gives none it can read. */
function estimate(value: unknown): string | null {
  const clock = readClock(value);
  const date = clock?.local_time ?? clock?.time;
  return date ? date.slice(0, 10) : null;
}

/** The scans newest first, staged by their codes and wording, and the shipment's stage and estimate. */
export function parseZieglerReply(body: string, raw: string): CarrierResult {
  normalizeZieglerNumber(raw);
  const head = body.slice(0, 64_000);
  if (CHALLENGE.test(head)) throw new ChallengeError(PROVIDER, `${PROVIDER} answered with a browser check`);
  // The key it answers a number of another shape with, which the adapter never sends.
  if (body.trim() === 'ERR-KEY') throw new IndeterminateError(PROVIDER, `${PROVIDER} refused the lookup key`);
  let reply: unknown;
  try {
    reply = JSON.parse(body);
  } catch {
    if (BROKEN.test(head)) throw new TransportError(PROVIDER, `${PROVIDER} tracker failed to read its database`);
    throw new SchemaError(PROVIDER, `${PROVIDER} returned a reply that is not JSON`);
  }
  if (!isRecord(reply) || typeof reply.statut !== 'string') throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid reply`);
  const status = reply.statut.trim().toUpperCase();
  if (status === 'NOT-FOUND') throw new NotFoundError(PROVIDER);
  // NO-CONNECT sends the page to the sign-in; ERROR is the page's "an error has occurred".
  if (status === 'NO-CONNECT') throw new TransportError(PROVIDER, `${PROVIDER} tracker asked to sign in`);
  if (status === 'ERROR' || BROKEN.test(status)) throw new TransportError(PROVIDER, `${PROVIDER} tracker reported an error`);
  if (status !== 'OK') throw new SchemaError(PROVIDER, `${PROVIDER} returned an unknown status`);
  const shipment = reply.tabEnvoi;
  if (!isRecord(shipment)) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid shipment`);
  const scans = shipment.tabTracking ?? [];
  if (!Array.isArray(scans) || scans.length > MAX_EVENTS) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid list of scans`);

  const seen = new Set<string>();
  const events: CarrierEvent[] = [];
  for (const scan of scans) {
    if (!isRecord(scan)) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid scan`);
    const description = textFromHtml(scan.descr, 300);
    if (!description) continue;
    const when = readClock(scan.dateEvt);
    if (!when) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid scan time`);
    const situation = code(scan.codeSitu);
    const provider = situation ? zieglerCode(situation, code(scan.codeJust)) : null;
    const key = JSON.stringify([when, provider, description]);
    if (seen.has(key)) continue;
    seen.add(key);
    const staged = zieglerStage(provider, description);
    events.push({ ...when, description, ...(provider ? { provider_code: provider } : {}),
      ...(staged ? { stage: staged.stage, stage_source: staged.source } : {}) });
  }
  if (!events.length) throw new NoHistoryError(PROVIDER, undefined, { reason: 'listed' });

  // Newest first; scans at the same time keep the reply's order.
  const sortKey = (event: CarrierEvent) => event.time ?? event.local_time!;
  events.sort((a, b) => (sortKey(a) < sortKey(b) ? 1 : sortKey(a) > sortKey(b) ? -1 : 0));
  const latest = events[0]!;
  // The page shows a cancelled shipment's notice in place of its progress.
  const cancelled = textFromHtml(shipment.eventCancel, 300) !== '';
  const lead = leadingScan(events, statusMap);
  const stage: Stage | undefined = cancelled ? 'exception' : lead?.stage as Stage | undefined;
  const expected = stage === 'delivered' || stage === 'returned' || cancelled ? null : estimate(shipment.dateArrPrev);
  // The page writes " Kg" after the weight and "Signatory" before `geo_sign`.
  const kilograms = Number(cleanScalar(shipment.poidsTotal, 16).replace(',', '.'));
  const signatory = stage === 'delivered' ? textFromHtml(shipment.geo_sign, 120) : '';
  return {
    status: stage ? languageStageStatus(stage) : 'unknown',
    ...(stage ? { current_stage: stage, current_stage_source: cancelled ? 'carrier_map' : lead!.stage_source ?? 'carrier_map' } : {}),
    last_status_text: latest.description!,
    last_update: latest.time ?? null,
    ...(latest.local_time ? { last_update_local: latest.local_time } : {}),
    expected_delivery: expected,
    ...(kilograms > 0 && Number.isFinite(kilograms) ? { weight_kg: kilograms } : {}),
    ...(signatory ? { signed_by: signatory } : {}),
    events,
  };
}
