/**
 * Perú Box Air's tracker on Powersys, the Lima software firm that runs its tracking. Powersys's tracking
 * widget asks `api.powersys.com.pe/api/v1/tracking/{site}/{number}`, the site being the courier's host,
 * which answers a list: the guide's summary first (`cEstado`, its weight, pieces and references), then
 * one row per scan (`fecha`, the motive's wording `desmot`, its code `codmot` and the widget's progress
 * step `ordmot`, with the observation, user and document fields beside them). A guide it does not hold
 * gets the summary GUIA NO ENCONTRADA and an undated row TRACKING NO ENCONTRADO; the widget reads an
 * empty list as not found too.
 *
 * The widget shows a scan's time as the reply writes it, without a zone, so a time without an offset is
 * a wall clock.
 */
import { ChallengeError, InvalidInputError, NoHistoryError, NotFoundError, SchemaError } from '../../core/errors/index.js';
import type { CarrierEvent, CarrierResult } from '../../core/result/index.js';
import { leadingScan } from '../../core/result/unstaged.js';
import { languageStageStatus, type Stage } from '../../core/status/index.js';
import { clean } from '../../core/transport/text.js';
import { isRecord } from '../../core/types.js';
import { peruBoxAirStage, statusMap } from './status.js';

export const PROVIDER = 'Perú Box Air';
// A guide's reply is a few kilobytes.
export const PERU_BOX_AIR_MAX_BYTES = 256 * 1024;
const MAX_ROWS = 300;
// The tracking page takes 4 to 30 letters, digits and hyphens; a guide has a digit.
const NUMBER = /^(?=[A-Z-]*\d)[A-Z0-9][A-Z0-9-]{3,29}$/;
// "2026-03-14 10:32:05" or an ISO time, with or without seconds, fractions and an offset.
const CLOCK = /^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})(?::(\d{2}))?(?:\.\d+)?(Z|[+-]\d{2}:?\d{2})?$/;
const CHALLENGE = /<title>\s*(?:Just a moment|Attention Required|Access Denied|403 Forbidden)|_cf_chl_opt|cf-turnstile|challenge-platform|captcha|awswaf/i;
// The summary and the row of a guide the tracker does not hold.
const NO_GUIDE = 'GUIA NO ENCONTRADA';
const NO_TRACKING = 'TRACKING NO ENCONTRADO';

const text = (value: unknown, max: number) => (typeof value === 'string' ? clean(value, max) : '');
const upper = (value: unknown) => text(value, 120).toUpperCase().replace(/\s+/gu, ' ');
const invalid = (message: string): never => { throw new SchemaError(PROVIDER, `${PROVIDER} ${message}`); };

/** A Perú Box Air guide or AWB number, upper case and without spaces, as the tracking page sends it. */
export function normalizePeruBoxAirNumber(raw: string): string {
  const number = typeof raw === 'string' && raw.length <= 64 ? raw.toUpperCase().replace(/\s+/gu, '') : '';
  if (!NUMBER.test(number)) throw new InvalidInputError(PROVIDER, `${PROVIDER} guides are 4 to 30 letters, digits and hyphens`);
  return number;
}

/** A scan's time: an instant when it states its offset, else a wall clock, checked as a real date and time. */
function readClock(value: unknown): Pick<CarrierEvent, 'time' | 'local_time'> | null {
  const match = CLOCK.exec(text(value, 40));
  if (!match) return null;
  const [year, month, day, hour, minute] = match.slice(1, 6).map(Number) as [number, number, number, number, number];
  const check = new Date(Date.UTC(year, month - 1, day, hour, minute));
  if (year < 2000 || check.getUTCMonth() !== month - 1 || check.getUTCDate() !== day || check.getUTCHours() !== hour) return null;
  const wall = `${match[1]}-${match[2]}-${match[3]}T${match[4]}:${match[5]}:${match[6] ?? '00'}`;
  if (match[7]) {
    const offset = match[7] === 'Z' ? 'Z' : match[7].replace(/^([+-]\d{2}):?(\d{2})$/, '$1:$2');
    return { time: new Date(`${wall}${offset}`).toISOString() };
  }
  return { local_time: wall };
}

// "ENTREGADO A <name>": who took the parcel, as a delivery's observation words it.
const TAKEN = /^ENTREGADO A\s*:?\s*([^\d:]{2,80})$/i;

/** A code the reply gives as a string or a whole number. */
function codeOf(value: unknown, what: string): string | undefined {
  if (value === null || value === undefined || value === '') return undefined;
  if (typeof value === 'number' && Number.isInteger(value)) return String(value);
  if (typeof value === 'string' && /^\d{1,6}$/.test(value.trim())) return value.trim();
  return invalid(`returned an invalid ${what}`);
}

/**
 * The scans of the guide newest first, staged by their motive code, Powersys's customs wording, the
 * shared wording rules or the widget's step. A delivery's observation names who took the parcel. The
 * summary's weight, which has no unit, its pieces, contents and references, each row's user and document
 * and the other observations are not read.
 */
export function parsePeruBoxAirReply(body: string, raw: string): CarrierResult {
  normalizePeruBoxAirNumber(raw);
  if (CHALLENGE.test(body.slice(0, 64_000))) throw new ChallengeError(PROVIDER, `${PROVIDER} answered with a browser check`);
  let reply: unknown;
  try {
    reply = JSON.parse(body.replace(/^\uFEFF/, ''));
  } catch {
    return invalid('returned a reply that is not JSON');
  }
  if (!Array.isArray(reply)) return invalid('returned an unexpected reply');
  if (!reply.length) throw new NotFoundError(PROVIDER);
  if (reply.length > MAX_ROWS) return invalid('returned too many scans');
  if (!reply.every(isRecord)) return invalid('returned an invalid row');
  const [summary, ...rows] = reply as Record<string, unknown>[];
  if (!('cEstado' in summary!)) return invalid('returned a reply without its summary');

  const events: CarrierEvent[] = [];
  const takers = new Map<CarrierEvent, string>();
  let missing = upper(summary.cEstado) === NO_GUIDE;
  for (const row of rows) {
    const wording = text(row.desmot, 300);
    if (row.fecha === null || row.fecha === undefined || row.fecha === '') {
      // The not-found row has no date; an undated row is no scan.
      if (upper(wording) === NO_TRACKING) missing = true;
      continue;
    }
    const when = readClock(row.fecha) ?? invalid('returned an invalid scan time');
    const code = codeOf(row.codmot, 'motive code');
    const step = codeOf(row.ordmot, 'step');
    if (!wording) continue;
    const staged = peruBoxAirStage(code, step === undefined ? undefined : Number(step), wording);
    const event: CarrierEvent = { ...when, description: wording, ...(code ? { provider_code: code } : {}),
      ...(staged ? { stage: staged.stage, stage_source: staged.source } : {}) };
    const taker = event.stage === 'delivered' ? TAKEN.exec(text(row.obser, 200))?.[1]?.trim() : undefined;
    if (taker) takers.set(event, taker);
    events.push(event);
  }
  if (!events.length) {
    if (missing) throw new NotFoundError(PROVIDER);
    throw new NoHistoryError(PROVIDER, undefined, { reason: 'listed' });
  }

  // Newest first; the reply lists the scans oldest first, so its later row breaks a tie.
  const order = new Map(events.map((event, index) => [event, index]));
  const sortKey = (event: CarrierEvent) => event.time ?? event.local_time!;
  events.sort((a, b) => (sortKey(a) < sortKey(b) ? 1 : sortKey(a) > sortKey(b) ? -1 : order.get(b)! - order.get(a)!));
  const latest = events[0]!;
  const lead = leadingScan(events, statusMap);
  const stage = lead?.stage as Stage | undefined;
  const signer = stage === 'delivered' ? events.map((event) => takers.get(event)).find(Boolean) : undefined;
  return {
    status: stage ? languageStageStatus(stage) : 'unknown',
    ...(stage ? { current_stage: stage, current_stage_source: lead!.stage_source ?? 'carrier_map' } : {}),
    last_status_text: latest.description!,
    last_update: latest.time ?? null,
    ...(latest.local_time ? { last_update_local: latest.local_time } : {}),
    expected_delivery: null,
    ...(signer ? { signed_by: signer } : {}),
    events,
  };
}
