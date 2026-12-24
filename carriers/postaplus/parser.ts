/**
 * PostaPlus's tracker, `/api/postastagingservices/ShipmentTracking` on www.postaplus.com, which the home page's
 * script posts `[{"ShipmentNo": number}]` to. It answers `{response, responseMessage, responseResult}`, a row per
 * match: the waybill (`shipmentNo`), a summary (`st`) and the scans (`dt`), newest first. A scan has its event code
 * (`event`), wording (`eventName`), station code and name (`location`, `locationName`), its time (`dateTime`, as
 * `M/D/YYYY h:mm:ss AM`) and a free note. A waybill it does not hold gets `response` `FAILED` and `NO DATA FOUND` on
 * every row.
 *
 * Times are on the zone the request names in `timeZoneId`, a Windows zone id, else on each station's clock. The
 * adapter asks for UTC, so every time is an instant.
 *
 * The note of a delivery carries the signer's name and where they signed: the adapter never reads the notes.
 */
import { normalizeTrackingNumber } from '../../core/detection/index.js';
import { IndeterminateError, InvalidInputError, NoHistoryError, NotFoundError, SchemaError } from '../../core/errors/index.js';
import type { CarrierEvent, CarrierResult } from '../../core/result/index.js';
import { leadingScan } from '../../core/result/unstaged.js';
import { classifyWording, languageStageStatus, type Stage } from '../../core/status/index.js';
import { clean } from '../../core/transport/index.js';
import { isRecord } from '../../core/types.js';
import { postaPlusStage, statusMap } from './status.js';

export const PROVIDER = 'PostaPlus';
export const CARRIER = 'postaplus';
// A waybill's reply is a few kilobytes.
export const POSTAPLUS_MAX_BYTES = 512 * 1024;
// Waybills are twelve digits; the tracker is asked for any 6 to 30 letters and digits with a digit.
const NUMBER = /^(?=[A-Z]*\d)[A-Z0-9]{6,30}$/;
const CLOCK = /^(\d{1,2})\/(\d{1,2})\/(\d{4}) (\d{1,2}):(\d{2})(?::(\d{2}))? ?([AP]M)$/i;
const NOT_FOUND = /no\s+data\s+found/i;
const MAX_ROWS = 20;
const MAX_SCANS = 300;
// The shipment details page appends the signer's name to a delivery's wording in parentheses.
const SIGNER = /\s*\(([^()]*)\)\s*$/;
const NOBODY = /^(?:null|none|n\/a|customer|recipient|receiver)$/i;
// A delivery's note names the signer too, "POD Name: <name>", before where they signed.
const POD_NAME = /^\s*POD Name\s*:\s*([^\r\n]{2,120}?)\s*(?:\bLongitude\b|[\r\n]|$)/i;
const DELIVERY = /deliver/i;

/** A number PostaPlus's tracker can be asked for, upper case and without spaces or hyphens. */
export function normalizePostaPlusNumber(raw: string): string {
  const number = typeof raw === 'string' && raw.length <= 64 ? normalizeTrackingNumber(raw) : '';
  if (!NUMBER.test(number)) throw new InvalidInputError(PROVIDER, 'PostaPlus numbers are 6 to 30 letters and digits');
  return number;
}

const text = (value: unknown, max: number) => (typeof value === 'string' ? clean(value, max) : '');

/** A scan's time, `M/D/YYYY h:mm:ss AM` on UTC as the adapter asks for it, as an instant. */
function instant(value: unknown): string {
  const match = CLOCK.exec(text(value, 40));
  if (!match) throw new SchemaError(PROVIDER, 'PostaPlus returned an invalid scan time');
  const [month, day, year, hour12, minute] = match.slice(1, 6).map(Number) as [number, number, number, number, number];
  const second = Number(match[6] ?? 0);
  const hour = (hour12 % 12) + (match[7]!.toUpperCase() === 'PM' ? 12 : 0);
  const check = new Date(Date.UTC(year, month - 1, day, hour, minute, second));
  if (hour12 < 1 || hour12 > 12 || minute > 59 || second > 59 || check.getUTCMonth() !== month - 1 || check.getUTCDate() !== day) {
    throw new SchemaError(PROVIDER, 'PostaPlus returned an invalid scan time');
  }
  const pad = (part: number) => String(part).padStart(2, '0');
  return `${year}-${pad(month)}-${pad(day)}T${pad(hour)}:${pad(minute)}:${pad(second)}.000Z`;
}

function stageOf(code: string, wording: string): Pick<CarrierEvent, 'stage' | 'stage_source'> {
  const mapped = postaPlusStage(code || null, wording);
  if (mapped) return { stage: mapped, stage_source: 'carrier_map' };
  if (code && statusMap.gaps.some((gap) => gap.code === code.toUpperCase())) return {};
  const worded = classifyWording(wording, 'in_transit');
  return worded.source === 'none' ? {} : { stage: worded.stage, stage_source: worded.source };
}

/** The tracker's reply for one waybill, asked on UTC: its scans newest first, each at its instant. */
export function parsePostaPlusReply(body: string, raw: string): CarrierResult {
  const number = normalizePostaPlusNumber(raw);
  let reply: unknown;
  try {
    reply = JSON.parse(body.replace(/^\uFEFF/, ''));
  } catch (cause) {
    throw new SchemaError(PROVIDER, 'PostaPlus returned a reply that is not JSON', { cause });
  }
  if (!isRecord(reply) || typeof reply.response !== 'string') throw new SchemaError(PROVIDER, 'PostaPlus returned an invalid reply');
  const rows = reply.responseResult ?? [];
  if (!Array.isArray(rows) || rows.length > MAX_ROWS || !rows.every(isRecord)) throw new SchemaError(PROVIDER, 'PostaPlus returned invalid rows');
  const own = rows.filter((row) => normalizeTrackingNumber(text(row.shipmentNo, 64)) === number);
  if (reply.response.toUpperCase() !== 'SUCCESS') {
    const messages = [text(reply.responseMessage, 200), ...rows.map((row) => text(row.responseMessage, 200))];
    if (messages.every((message) => NOT_FOUND.test(message)) && rows.every((row) => own.includes(row))) {
      throw new NotFoundError(PROVIDER, 'PostaPlus has no waybill under this number');
    }
    throw new IndeterminateError(PROVIDER, 'PostaPlus could not look the waybill up');
  }
  const found = own.filter((row) => Array.isArray(row.dt));
  if (!found.length) throw new IndeterminateError(PROVIDER, 'PostaPlus did not answer with the waybill asked');
  if (found.length > 1) throw new IndeterminateError(PROVIDER, 'PostaPlus answered with more than one waybill under this number');
  const scans = found[0]!.dt as unknown[];
  if (scans.length > MAX_SCANS) throw new SchemaError(PROVIDER, 'PostaPlus returned too many scans');

  const seen = new Set<string>();
  const events: CarrierEvent[] = [];
  const signers = new Map<CarrierEvent, string>();
  for (const scan of scans) {
    if (!isRecord(scan)) throw new SchemaError(PROVIDER, 'PostaPlus returned an invalid scan');
    const worded = text(scan.eventName, 300);
    const rest = worded.replace(SIGNER, '');
    const description = DELIVERY.test(rest) ? rest : worded;
    if (!description) continue;
    const time = instant(scan.dateTime);
    const code = text(scan.event, 40);
    const location = text(scan.locationName, 120) || text(scan.location, 40);
    const key = JSON.stringify([time, code, description, location]);
    if (seen.has(key)) continue;
    seen.add(key);
    const event: CarrierEvent = { time, description, ...(code ? { provider_code: code } : {}), ...(location ? { location } : {}),
      ...stageOf(code, description) };
    const signer = event.stage === 'delivered' ? [POD_NAME.exec(typeof scan.note === 'string' ? scan.note : '')?.[1], description === rest ? SIGNER.exec(worded)?.[1] : '']
      .map((name) => clean(name, 120)).find((name) => /\p{L}{2}/u.test(name) && !NOBODY.test(name)) : undefined;
    if (signer) signers.set(event, signer);
    events.push(event);
  }
  if (!events.length) throw new NoHistoryError(PROVIDER, 'PostaPlus lists the waybill without scans', { reason: 'listed' });
  // Newest first; scans at the same instant keep the reply's order, newest first.
  const ordered = events.map((event, index) => ({ event, index }))
    .sort((left, right) => right.event.time!.localeCompare(left.event.time!) || left.index - right.index)
    .map(({ event }) => event);
  const lead = leadingScan(ordered, statusMap);
  const stage = lead?.stage as Stage | undefined;
  const latest = ordered[0]!;
  const signer = stage === 'delivered' ? ordered.map((event) => signers.get(event)).find(Boolean) : undefined;
  return {
    status: stage ? languageStageStatus(stage) : 'unknown',
    ...(stage ? { current_stage: stage, current_stage_source: lead!.stage_source ?? 'carrier_map' } : {}),
    last_status_text: latest.description!,
    last_update: latest.time!,
    expected_delivery: null,
    ...(signer ? { signed_by: signer } : {}),
    events: ordered,
  };
}
