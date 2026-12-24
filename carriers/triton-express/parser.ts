/**
 * Triton Express's public track and trace, `trackit` on login.tritonexpress.co.za, which answers an HTML page: a
 * waybill summary with the number asked (`Waybill Number`) and the service, a proof of delivery table, then the
 * detailed scans, oldest first, each an event, a branch's town, a day (`yyyyMMdd`) and a time to the minute. A
 * number the tracker does not hold gets the form again with "No information could be found for your selection
 * criteria". The summary's From and To are never read: the page cuts them short, whatever they name.
 */
import { DateTime } from 'luxon';
import { normalizeTrackingNumber } from '../../core/detection/index.js';
import { IndeterminateError, InvalidInputError, NoHistoryError, NotFoundError, SchemaError } from '../../core/errors/index.js';
import type { CarrierEvent, CarrierResult } from '../../core/result/index.js';
import { leadingScan } from '../../core/result/unstaged.js';
import { classifyWording, languageStageStatus, type Stage } from '../../core/status/index.js';
import { firstOccurrence } from '../../core/time/index.js';
import { textFromHtml } from '../../core/transport/index.js';
import { statusMap, tritonNotice, tritonStage } from './status.js';

export const PROVIDER = 'Triton Express';
export const CARRIER = 'triton-express';
// A page for one waybill is about 8 kilobytes.
export const TRITON_MAX_BYTES = 256 * 1024;
// South Africa keeps UTC+2 all year.
const ZONE = 'Africa/Johannesburg';
// The form takes up to 15 letters and digits (three letters and eight digits in the public sample).
const NUMBER = /^(?=[A-Z]*\d)[A-Z0-9]{4,15}$/;
const DAY = /^(\d{4})(\d{2})(\d{2})$/;
const TIME = /^(\d{2}):(\d{2})$/;
// The page breaks the notice over lines.
const NOT_FOUND = /No\s+information\s+could\s+be\s+found\s+for\s+your\s+selection\s+criteria/i;
const MAX_ROWS = 300;

/** A waybill number Triton's tracker can be asked for, upper case and without spaces or hyphens: the tracker reads it case by case. */
export function normalizeTritonNumber(raw: string): string {
  const number = typeof raw === 'string' && raw.length <= 64 ? normalizeTrackingNumber(raw) : '';
  if (!NUMBER.test(number)) throw new InvalidInputError(PROVIDER, 'Triton Express waybills are 4 to 15 letters and digits');
  return number;
}

/** A scan's instant from the day and the time the page prints, on South Africa's clock. */
function instantOf(day: string, time: string): string {
  const date = DAY.exec(day);
  const clock = TIME.exec(time);
  const local = date && clock ? `${date[1]}-${date[2]}-${date[3]}T${clock[1]}:${clock[2]}` : '';
  // Parsing in UTC checks the calendar digits only; Luxon rolls 24:00 over, so only a clock that reads back unchanged is kept.
  const wall = local ? DateTime.fromISO(local, { zone: 'UTC' }) : null;
  if (!wall?.isValid || wall.toFormat("yyyy-MM-dd'T'HH:mm") !== local) throw new SchemaError(PROVIDER, 'Triton Express returned an invalid scan time');
  return firstOccurrence(DateTime.fromISO(local, { zone: ZONE })).toISO({ suppressMilliseconds: true })!;
}

/** The text of the cell after a summary label, such as `Waybill Number`. */
function summary(page: string, label: string): string | null {
  const match = new RegExp(`<B\\s*>\\s*${label}\\s*</B>\\s*</TD>\\s*<TD[^>]*>([^<]*)</TD>`, 'i').exec(page);
  return match ? textFromHtml(match[1], 200) : null;
}

/** Who signed for the parcel and when, from the proof of delivery: the signer, the day, the time and the parcels. */
function proofOf(page: string): Pick<CarrierResult, 'signed_by' | 'delivered_at'> {
  const table = /<B\s*>\s*Proof of Delivery\s*<\/B>([\s\S]*?)<\/TABLE>/i.exec(page)?.[1] ?? '';
  const proofs = [...table.matchAll(/<tr\b[^>]*>([\s\S]*?)<\/tr>/gi)]
    .map((row) => [...row[1]!.matchAll(/<td\b[^>]*>([\s\S]*?)<\/td>/gi)].map((cell) => textFromHtml(cell[1], 120)))
    .filter((cells) => cells.length === 4 && DAY.test(cells[1]!));
  // A waybill delivered in parts has a row for each.
  if (proofs.length !== 1) return {};
  const [signer, day, time] = proofs[0] as [string, string, string, string];
  return { ...(/\p{L}/u.test(signer) ? { signed_by: signer } : {}), ...(TIME.test(time) ? { delivered_at: instantOf(day, time) } : {}) };
}

function stageOf(event: string): Pick<CarrierEvent, 'stage' | 'stage_source'> {
  const mapped = tritonStage(event);
  if (mapped) return { stage: mapped, stage_source: 'carrier_map' };
  if (tritonNotice(event)) return {};
  const worded = classifyWording(event, 'in_transit');
  return worded.source === 'none' ? {} : { stage: worded.stage, stage_source: worded.source };
}

/** The tracker's page for one waybill: its scans newest first, with the service the summary names and who signed for it. */
export function parseTritonPage(html: string, raw: string): CarrierResult {
  const number = normalizeTritonNumber(raw);
  const waybill = summary(html, 'Waybill Number');
  if (waybill === null) {
    if (NOT_FOUND.test(html)) throw new NotFoundError(PROVIDER, 'Triton Express has no waybill under this number');
    throw new SchemaError(PROVIDER, 'Triton Express returned a page without its waybill summary');
  }
  if (normalizeTrackingNumber(waybill) !== number) throw new IndeterminateError(PROVIDER, 'Triton Express did not answer with the number asked');
  const header = /<B\s*>\s*Detailed Track and Trace\s*<\/B>/i.exec(html);
  if (!header) throw new SchemaError(PROVIDER, 'Triton Express returned a page without its scan table');
  const end = html.indexOf('</TABLE>', header.index);
  const table = html.slice(header.index, end < 0 ? undefined : end);
  const rows = [...table.matchAll(/<tr\b[^>]*>([\s\S]*?)<\/tr>/gi)]
    .map((row) => [...row[1]!.matchAll(/<td\b[^>]*>([\s\S]*?)<\/td>/gi)].map((cell) => textFromHtml(cell[1], 300)))
    // The heading rows and the blank rows around the scans.
    .filter((cells) => cells.length === 4 && cells.every((cell) => !/^(?:Event|Location|Date|Time)$/i.test(cell)) && cells.some(Boolean));
  if (rows.length > MAX_ROWS) throw new SchemaError(PROVIDER, 'Triton Express returned too many scans');

  const seen = new Set<string>();
  const events: CarrierEvent[] = [];
  for (const [description, location, day, time] of rows as [string, string, string, string][]) {
    if (!description) throw new SchemaError(PROVIDER, 'Triton Express returned a scan without its event');
    const at = instantOf(day, time);
    const key = JSON.stringify([at, description, location]);
    if (seen.has(key)) continue;
    seen.add(key);
    events.push({ time: at, description, ...(location ? { location } : {}), ...stageOf(description) });
  }
  if (!events.length) throw new NoHistoryError(PROVIDER, 'Triton Express lists the waybill without scans', { reason: 'listed' });
  // The page lists its scans oldest first; scans of one minute keep that order, reversed.
  const ordered = events.map((event, index) => ({ event, index }))
    .sort((left, right) => Date.parse(right.event.time!) - Date.parse(left.event.time!) || right.index - left.index)
    .map(({ event }) => event);
  const lead = leadingScan(ordered, statusMap);
  const stage = lead?.stage as Stage | undefined;
  const service = summary(html, 'Service Type');
  return {
    status: stage ? languageStageStatus(stage) : 'unknown',
    ...(stage ? { current_stage: stage, current_stage_source: lead!.stage_source ?? 'carrier_map' } : {}),
    last_status_text: ordered[0]!.description!,
    last_update: ordered[0]!.time!,
    expected_delivery: null,
    ...(stage === 'delivered' ? proofOf(html) : {}),
    ...(service ? { service_name: service } : {}),
    events: ordered,
  };
}
