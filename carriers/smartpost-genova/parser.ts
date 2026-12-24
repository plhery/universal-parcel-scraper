/**
 * Smartpost Genova's tracker, Post Office Manager by DFSystems. The tracking page Smartpost's site frames
 * (`clienti.postofficemanager.it/Tracking/tracking.php?domain=smartpostgenova`) opens
 * `ibrida.postofficemanager.it/hybrid/modules/tracking/search.php`, whose script posts the barcode as `search`,
 * with the operator's `domain` and `public` 0, to `search_ajax.php`. The reply holds `ShowCopyright`,
 * `JudicialResult` (empty, or the notice of a judicial act and its barcodes) and `Results`: first the site that
 * produced the mailing (`SiteName`, `City` and coordinates), then the steps (`SiteName`, `Date`, `State`, `Note`,
 * `Fase`). The script marks a step of phase 4 delivered and one of phase 5 not delivered, and skips a step dated
 * 1970-01-01 01:00:00. A barcode the operator does not hold gets no results.
 *
 * The page shows a step's time as it comes, without a zone: a wall clock in Italy.
 */
import { IndeterminateError, InvalidInputError, NoHistoryError, NotFoundError, SchemaError } from '../../core/errors/index.js';
import type { CarrierEvent, CarrierResult } from '../../core/result/index.js';
import { leadingScan } from '../../core/result/unstaged.js';
import { classifyWording, languageStageStatus, type Stage } from '../../core/status/index.js';
import type { CarrierStatusMap } from '../../core/status/statusMap.js';
import { calendarDay } from '../../core/time/index.js';
import { textFromHtml } from '../../core/transport/text.js';
import { isRecord } from '../../core/types.js';

export const PROVIDER = 'Smartpost Genova';
/** The operator's tenant on Post Office Manager. */
export const DOMAIN = 'smartpostgenova';
export const SMARTPOST_MAX_BYTES = 256 * 1024;
const MAX_STEPS = 300;
// Smartpost publishes no layout: 6 to 40 letters, digits and hyphens, with a digit.
const NUMBER = /^(?=[A-Z-]*\d)[A-Z0-9-]{6,40}$/;
// "2026-03-02 09:14:00", seconds optional.
const CLOCK = /^(\d{4})-(\d{2})-(\d{2}) ([01]\d|2[0-3]):([0-5]\d)(?::([0-5]\d))?$/;
// A step the system holds without a time: the epoch on Italy's clock, which the page skips, or a zero date.
const UNDATED = /^(?:1970-01-01|0000-00-00)\b/;
// What a step of phase 5, not delivered, can say more precisely.
const NOT_DELIVERED: ReadonlySet<Stage> = new Set(['failed_attempt', 'ready_for_pickup', 'exception', 'returned']);

/**
 * A step's stage by its phase: 4 is a delivery and 5 a delivery that did not happen, which its wording can
 * name more precisely. Other phases leave the step to the shared wording rules.
 */
export function faseStage(code: string | null, wording: string): Stage | undefined {
  if (code === '4') return 'delivered';
  if (code !== '5') return undefined;
  const worded = classifyWording(wording, 'in_transit');
  return worded.source !== 'none' && NOT_DELIVERED.has(worded.stage) ? worded.stage : 'failed_attempt';
}

export const statusMap: CarrierStatusMap = { stage: faseStage, gaps: [] };

/** A Smartpost barcode, upper case and without spaces. */
export function normalizeSmartpostNumber(raw: string): string {
  const number = typeof raw === 'string' && raw.length <= 64 ? raw.toUpperCase().replace(/\s+/gu, '') : '';
  if (!NUMBER.test(number)) throw new InvalidInputError(PROVIDER, `${PROVIDER} barcodes are 6 to 40 letters, digits and hyphens`);
  return number;
}

/** A step's wall clock, checked as a real date and time; null for a step the system holds without one. */
function wallClock(value: unknown): string | null {
  const raw = typeof value === 'string' ? value.trim() : '';
  if (!raw || UNDATED.test(raw)) return null;
  const match = CLOCK.exec(raw);
  const day = match && calendarDay(Number(match[1]), Number(match[2]), Number(match[3]));
  if (!match || !day) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid step time`);
  return `${day}T${match[4]}:${match[5]}:${match[6] ?? '00'}`;
}

/** A step's phase as a code, from a number or a string of digits. */
function phase(value: unknown): string | null {
  if (value === null || value === undefined || value === '') return null;
  const code = typeof value === 'number' && Number.isInteger(value) ? String(value) : typeof value === 'string' ? value.trim() : '';
  if (!/^\d{1,3}$/.test(code)) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid step phase`);
  return code;
}

/**
 * The reply for one barcode: its steps newest first, by the site that handled them, staged by their phase and
 * wording, with the note of the delivery. The site that produced the mailing, its coordinates and the other steps'
 * notes are not read.
 */
export function parseSmartpostReply(body: string, raw: string): CarrierResult {
  normalizeSmartpostNumber(raw);
  let reply: unknown;
  try {
    reply = JSON.parse(body);
  } catch {
    throw new SchemaError(PROVIDER, `${PROVIDER} returned a reply that is not JSON`);
  }
  if (!isRecord(reply) || !Array.isArray(reply.Results)) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid reply`);
  const results: readonly unknown[] = reply.Results;
  if (!results.length) {
    // The operator's settings come back as text; the defaults for a tenant the tracker did not read are numbers.
    if (typeof reply.ShowCopyright === 'string') throw new NotFoundError(PROVIDER);
    throw new IndeterminateError(PROVIDER, `${PROVIDER} answered without reading the operator's records`);
  }
  if (results.length > MAX_STEPS + 1 || !results.every(isRecord)) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid list of steps`);

  const events: CarrierEvent[] = [];
  const notes = new Map<CarrierEvent, string>();
  const seen = new Set<string>();
  for (const step of results.slice(1) as Record<string, unknown>[]) {
    const local_time = wallClock(step.Date);
    const description = textFromHtml(step.State, 300);
    if (!local_time || !description) continue;
    const location = textFromHtml(step.SiteName, 120);
    const code = phase(step.Fase);
    const key = JSON.stringify([local_time, description, location, code]);
    if (seen.has(key)) continue;
    seen.add(key);
    const coded = faseStage(code, description);
    const worded = coded ? undefined : classifyWording(description, 'in_transit');
    const staged = coded ? { stage: coded, stage_source: 'carrier_map' } : worded!.source !== 'none' ? { stage: worded!.stage, stage_source: worded!.source } : {};
    const event: CarrierEvent = { local_time, description, ...(location ? { location } : {}), ...(code ? { provider_code: code } : {}), ...staged };
    events.push(event);
    notes.set(event, textFromHtml(step.Note, 300));
  }
  if (!events.length) throw new NoHistoryError(PROVIDER, undefined, { reason: 'listed' });

  // Newest first; the reply's own order breaks ties.
  events.sort((a, b) => (a.local_time! < b.local_time! ? 1 : a.local_time! > b.local_time! ? -1 : 0));
  const latest = events[0]!;
  const lead = leadingScan(events, statusMap);
  const stage = lead?.stage as Stage | undefined;
  const note = stage === 'delivered' ? notes.get(events.find((event) => event.stage === 'delivered')!) : '';
  return {
    status: stage ? languageStageStatus(stage) : 'unknown',
    ...(stage ? { current_stage: stage, current_stage_source: lead!.stage_source ?? 'carrier_map' } : {}),
    last_status_text: latest.description!,
    last_update: null,
    last_update_local: latest.local_time!,
    expected_delivery: null,
    ...(note ? { delivery_note: note } : {}),
    events,
  };
}
