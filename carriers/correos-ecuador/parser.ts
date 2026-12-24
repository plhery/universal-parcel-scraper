import { isValidS10TrackingNumber, normalizeTrackingNumber } from '../../core/detection/index.js';
import {
  ChallengeError, IndeterminateError, InvalidInputError, NoHistoryError, NotFoundError, SchemaError,
} from '../../core/errors/index.js';
import type { CarrierEvent, CarrierResult } from '../../core/result/index.js';
import { signerOrSpot } from '../../core/result/signer.js';
import { leadingScan } from '../../core/result/unstaged.js';
import { languageStageStatus, type Stage } from '../../core/status/index.js';
import { calendarDay } from '../../core/time/index.js';
import { clean } from '../../core/transport/index.js';
import { isRecord } from '../../core/types.js';
import { correosEcuadorStage, receiverOf, statusMap, withoutReceiver } from './status.js';

export const PROVIDER = 'Servicios Postales del Ecuador';
export const CORREOS_ECUADOR_ORIGIN = 'https://sipostal.serviciopostal.gob.ec';
/** The tracking page, which looks up the code its `q` parameter gives. */
export const CORREOS_ECUADOR_TRACKING = `${CORREOS_ECUADOR_ORIGIN}/tracking`;
// An answer with five scans is about 1 kB.
export const CORREOS_ECUADOR_MAX_BYTES = 256 * 1024;

/** The public route the tracking page reads a code's first page of scans from, as the page asks it. */
export function correosEcuadorEndpoint(number: string): string {
  return `${CORREOS_ECUADOR_ORIGIN}/api-core/api/v1/public/shipments/${encodeURIComponent(number)}/tracking?page=1`;
}

const MAX_SCANS = 300;
const MAX_TOTAL = 100_000;
// A scan's day, as the page reads it: ISO's, with or without a clock, or day, month and year between slashes.
const ISO_DAY = /^(\d{4})-(\d{1,2})-(\d{1,2})(?:[T ](\d{1,2}):(\d{2})(?::\d{2}(?:\.\d{1,7})?)?)?$/;
const SLASH_DAY = /^(\d{1,2})\/(\d{1,2})\/(\d{4})(?: (\d{1,2}):(\d{2})(?::\d{2})?)?$/;
// A scan's clock, to the second; the page shows hours and minutes.
const CLOCK = /^(\d{1,2}):(\d{2})(?::\d{2}(?:\.\d{1,7})?)?$/;
// A scan the sending post reports names its country in ISO's style, "United States of America (the)".
const THE = /\s*\(the\)$/i;
// Ecuador's office of exchange receiving an item from abroad, and customs' work on an import.
const INWARD = /^Recibido Ecuador\b|\bimportaci[oó]n\b/i;
const ECUADOR = /^ecuador$/i;
// A firewall's, CDN's or bot check's page in place of the tracker's answer, which can come back with HTTP 200.
const BLOCKED = /<title>\s*(?:Just a moment|Attention Required|Access Denied|Request Rejected|Web Page Blocked|Bot Verification)|requested URL was rejected|_cf_chl_opt|cf-turnstile|hcaptcha/i;

/**
 * The tracker takes UPU S10 item codes, as its example shows: Servicios
 * Postales del Ecuador's own and those of the posts that send mail to Ecuador.
 * The check digit must hold.
 */
export function normalizeCorreosEcuadorNumber(raw: string): string {
  const number = typeof raw === 'string' && raw.length <= 64 ? normalizeTrackingNumber(raw) : '';
  if (isValidS10TrackingNumber(number)) return number;
  throw new InvalidInputError(PROVIDER, 'Servicios Postales del Ecuador tracks S10 item codes');
}

/** Whether a reply is a block page instead of the tracker's own. */
export function isCorreosEcuadorBlocked(text: string): boolean {
  return BLOCKED.test(text.slice(0, 64_000));
}

/** The tracker's JSON reply; a block page is a challenge, and anything else that is not JSON a changed route. */
export function correosEcuadorReply(text: string): unknown {
  if (isCorreosEcuadorBlocked(text)) throw new ChallengeError(PROVIDER, 'Servicios Postales del Ecuador answered with a block page');
  try {
    return JSON.parse(text.replace(/^\uFEFF/, ''));
  } catch (error) {
    throw new SchemaError(PROVIDER, 'Servicios Postales del Ecuador returned a reply that is not JSON', { cause: error });
  }
}

/** A scan's wall clock, calendar-checked, to the minute the page shows. */
function wallClock(dayText: unknown, clockText: unknown): string {
  const dayValue = clean(dayText, 40);
  const iso = ISO_DAY.exec(dayValue);
  const slash = iso ? null : SLASH_DAY.exec(dayValue);
  let date: string | null = null;
  if (iso) date = calendarDay(Number(iso[1]), Number(iso[2]), Number(iso[3]));
  else if (slash) {
    // The page reads the day first, unless the second number cannot be a month.
    const [first, second] = [Number(slash[1]), Number(slash[2])];
    date = second > 12 ? calendarDay(Number(slash[3]), first, second) : calendarDay(Number(slash[3]), second, first);
  }
  // The clock comes on its own; the day's is read only without it, as the page does.
  const clockValue = clean(clockText, 20);
  const given = clockValue !== '' && clockValue !== '-';
  const clock = given ? CLOCK.exec(clockValue) : null;
  const hours = given ? clock?.[1] : iso?.[4] ?? slash?.[4];
  const minutes = given ? clock?.[2] : iso?.[5] ?? slash?.[5];
  if (!date || hours === undefined || minutes === undefined || Number(hours) > 23 || Number(minutes) > 59) {
    throw new SchemaError(PROVIDER, 'Servicios Postales del Ecuador returned an invalid scan time');
  }
  return `${date}T${hours.padStart(2, '0')}:${minutes}:00`;
}

/** Where a scan was made: the office, then its country, which the sending post's scans name in ISO's style. */
function placeOf(office: unknown, country: unknown): string {
  const parts: string[] = [];
  for (const part of [clean(office, 120), clean(country, 80)].map((text) => text.replace(THE, ''))) {
    if (part && !parts.some((seen) => seen.toLowerCase() === part.toLowerCase())) parts.push(part);
  }
  return clean(parts.join(', '), 160);
}

/** A scan, whether it was made in Ecuador, and who took the item. */
function scanOf(scan: unknown): { event: CarrierEvent; inEcuador: boolean; taker: string } {
  if (!isRecord(scan)) throw new SchemaError(PROVIDER, 'Servicios Postales del Ecuador returned an invalid scan');
  // A delivery names who took the item, with their cédula, which is dropped. The remark repeats them.
  const wording = clean(scan.gestion, 300);
  const description = clean(withoutReceiver(wording), 200);
  if (!description) throw new SchemaError(PROVIDER, 'Servicios Postales del Ecuador returned a scan without wording');
  const location = placeOf(scan.oficina, scan.pais);
  const staged = correosEcuadorStage(description, scan.estaEnAduana === true);
  return { event: {
    local_time: wallClock(scan.fecha, scan.hora),
    ...(location ? { location } : {}),
    description,
    ...(staged ? { stage: staged.stage, stage_source: staged.source } : {}),
  }, inEcuador: ECUADOR.test(clean(scan.pais, 80)), taker: receiverOf(wording) };
}

function count(value: unknown): number | null {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0 && value <= MAX_TOTAL ? value : null;
}

/**
 * The tracker's answer for a code: whether it found the code, which it
 * repeats, and the code's newest scans, newest first, with the count of all of
 * them. A guest gets the newest five; the rest are for the account the item is
 * registered to. A scan has a day, a clock, its wording, the office and the
 * country where it was made, and whether the item was in customs. A delivery
 * names who took the item, whose cédula is dropped.
 */
export function parseCorreosEcuador(reply: unknown, rawNumber: string): CarrierResult {
  const number = normalizeCorreosEcuadorNumber(rawNumber);
  const data = isRecord(reply) && reply.success === true ? reply.data : undefined;
  if (!isRecord(data) || typeof data.encontrado !== 'boolean' || !Array.isArray(data.eventos) || typeof data.guia !== 'string') {
    throw new SchemaError(PROVIDER, 'Servicios Postales del Ecuador returned an unexpected reply');
  }
  if (normalizeTrackingNumber(clean(data.guia, 64)) !== number) {
    throw new IndeterminateError(PROVIDER, 'Servicios Postales del Ecuador answered for another code');
  }
  const scans = data.eventos;
  if (!data.encontrado) {
    if (scans.length) throw new SchemaError(PROVIDER, 'Servicios Postales del Ecuador returned scans for a code it did not find');
    throw new NotFoundError(PROVIDER);
  }
  if (!scans.length) throw new NoHistoryError(PROVIDER);
  if (scans.length > MAX_SCANS) throw new SchemaError(PROVIDER, 'Servicios Postales del Ecuador returned an oversized history');
  const total = count(data.totalEventos);
  if (total === null) throw new SchemaError(PROVIDER, 'Servicios Postales del Ecuador returned an invalid scan count');

  const read = scans.map(scanOf);
  const seen = new Set<string>();
  const events: CarrierEvent[] = [];
  for (const { event } of read) {
    // A scan the tracker lists twice is kept once.
    const identity = JSON.stringify(event);
    if (seen.has(identity)) continue;
    seen.add(identity);
    events.push(event);
  }
  const latest = events[0]!;
  const current = leadingScan(events, statusMap);
  const stage = current?.stage as Stage | undefined;
  const taker = stage === 'delivered' ? read.find(({ event }) => event.stage === 'delivered')?.taker : '';
  // An item received from abroad, cleared as an import or delivered in Ecuador is delivered in Ecuador.
  const inward = read.some(({ event, inEcuador }) => INWARD.test(event.description!) || (inEcuador && event.stage === 'delivered'));
  return {
    status: stage ? languageStageStatus(stage) : 'unknown',
    ...(stage ? { current_stage: stage, current_stage_source: current!.stage_source } : {}),
    last_status_text: latest.description!,
    last_update: null,
    last_update_local: latest.local_time!,
    expected_delivery: null,
    ...(inward ? { destination_country: 'EC' } : {}),
    ...signerOrSpot(taker ?? ''),
    // A guest sees the newest scans of a longer history.
    ...(total > scans.length ? { history_truncated: true } : {}),
    events,
  };
}
