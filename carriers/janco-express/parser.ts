/**
 * JANCO Express's tracker. Its tracking page posts the number as a form to
 * `track.jancoexpress.com/cargotracking_xp/api/itcommon/general_sql`, naming the stored query
 * `iteleo_sql\d_sp_iteleo_single_cargo_track` with `as_tracking_type` `XPORDER`. The reply is a list: empty for a
 * number the tracker does not hold, else one row with the order (`tracking_no`), its booking and its milestones,
 * an XML string of `row` elements with a status (`status_descp`), its time (`status_date`) and a remark.
 *
 * The page shows each milestone's status and time, newest first, as the browser's own clock reads a time
 * without a zone; the reply states none, so a milestone keeps its wall clock.
 */
import { SaxesParser } from 'saxes';
import { normalizeTrackingNumber } from '../../core/detection/normalize.js';
import { IndeterminateError, InvalidInputError, NoHistoryError, NotFoundError, SchemaError } from '../../core/errors/index.js';
import type { CarrierEvent, CarrierResult } from '../../core/result/index.js';
import { leadingScan } from '../../core/result/unstaged.js';
import { classifyWording, languageStageStatus, type Stage } from '../../core/status/index.js';
import type { CarrierStatusMap } from '../../core/status/statusMap.js';
import { clean } from '../../core/transport/text.js';
import { isRecord } from '../../core/types.js';

export const PROVIDER = 'JANCO Express';
export const JANCO_MAX_BYTES = 512 * 1024;
const MAX_EVENTS = 300;
// An order number: JE and the order's letters and digits in the public example; the tracker takes up to twenty.
const NUMBER = /^(?=[A-Z]*\d)[A-Z0-9]{6,20}$/;
// "2017-03-07T09:35:13.727" as SQL Server writes a time, or with a space; never with a zone in this reply.
const CLOCK = /^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})(?::(\d{2})(?:\.\d{1,7})?)?$/;

/** JANCO's milestones are free text in English: the shared rules stage them. */
export const statusMap: CarrierStatusMap = { stage: () => undefined, gaps: [] };

interface Element { name: string; attributes: Record<string, string>; text: string; children: Element[] }

/** A JANCO order number, upper case and without spaces or separators. */
export function normalizeJancoNumber(raw: string): string {
  const number = typeof raw === 'string' && raw.length <= 64 ? normalizeTrackingNumber(raw) : '';
  if (!NUMBER.test(number)) throw new InvalidInputError(PROVIDER, `${PROVIDER} order numbers are 6 to 20 letters and digits`);
  return number;
}

/** The milestones' XML as elements with their attributes; null when it is not one well-formed document. */
function document(xml: string): Element | null {
  if (new TextEncoder().encode(xml).byteLength > JANCO_MAX_BYTES) return null;
  const parser = new SaxesParser();
  const stack: Element[] = [];
  let root: Element | undefined;
  let count = 0;
  const invalid = (): never => { throw new SyntaxError('invalid XML'); };
  parser.on('error', invalid);
  parser.on('doctype', invalid);
  parser.on('opentag', (tag) => {
    if (++count > 5_000 || stack.length >= 8) invalid();
    const node: Element = { name: tag.name, attributes: { ...tag.attributes }, text: '', children: [] };
    if (stack.length) stack.at(-1)!.children.push(node);
    else if (root) invalid();
    else root = node;
    stack.push(node);
  });
  const text = (value: string) => { if (stack.length) stack.at(-1)!.text += value; };
  parser.on('text', text);
  parser.on('cdata', text);
  parser.on('closetag', () => { stack.pop(); });
  try { parser.write(xml).close(); } catch { return null; }
  return root && !stack.length ? root : null;
}

/** A milestone's fields, written as attributes or as child elements, as the page's XML reader takes either. */
function fields(row: Element): Record<string, string> {
  const values: Record<string, string> = { ...row.attributes };
  for (const child of row.children) {
    if (child.children.length) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid milestone`);
    values[child.name] = child.text;
  }
  return values;
}

/** The milestones, from the root's `row` elements, or the root itself when it is the only row. */
function milestones(xml: unknown): Record<string, string>[] {
  if (xml === null || xml === undefined || xml === '') return [];
  if (typeof xml !== 'string') throw new SchemaError(PROVIDER, `${PROVIDER} returned invalid milestones`);
  const root = document(xml);
  if (!root) throw new SchemaError(PROVIDER, `${PROVIDER} returned invalid milestones`);
  const rows = root.name === 'row' ? [root] : root.children.filter((child) => child.name === 'row');
  if (rows.length > MAX_EVENTS) throw new SchemaError(PROVIDER, `${PROVIDER} returned too many milestones`);
  return rows.map(fields);
}

/** A milestone's wall clock, checked as a real date and time. */
function wallClock(value: string): string | null {
  const match = CLOCK.exec(value.trim());
  if (!match) return null;
  const [year, month, day, hour, minute] = match.slice(1, 6).map(Number) as [number, number, number, number, number];
  const check = new Date(Date.UTC(year, month - 1, day, hour, minute));
  if (check.getUTCMonth() !== month - 1 || check.getUTCDate() !== day || check.getUTCHours() !== hour || check.getUTCMinutes() !== minute) return null;
  return `${match[1]}-${match[2]}-${match[3]}T${match[4]}:${match[5]}:${match[6] ?? '00'}`;
}

/** The order's row: its milestones newest first, staged by their wording. */
export function parseJancoReply(body: string, raw: string): CarrierResult {
  const number = normalizeJancoNumber(raw);
  let reply: unknown;
  try {
    reply = JSON.parse(body);
  } catch {
    throw new SchemaError(PROVIDER, `${PROVIDER} returned a reply that is not JSON`);
  }
  if (!Array.isArray(reply)) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid reply`);
  if (!reply.length) throw new NotFoundError(PROVIDER);
  if (reply.length > 1 || !isRecord(reply[0])) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid reply`);
  const order = reply[0];
  if (typeof order.tracking_no !== 'string' || normalizeTrackingNumber(order.tracking_no) !== number) {
    throw new IndeterminateError(PROVIDER, `${PROVIDER} answered for another number`);
  }

  const seen = new Set<string>();
  const events: CarrierEvent[] = [];
  for (const milestone of milestones(order.milestone)) {
    const description = clean(milestone.status_descp ?? '', 300);
    if (!description) continue;
    const local = wallClock(milestone.status_date ?? '');
    if (!local) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid milestone time`);
    const key = `${local}|${description}`;
    if (seen.has(key)) continue;
    seen.add(key);
    const worded = classifyWording(description, 'in_transit');
    events.push({ local_time: local, description, ...(worded.source !== 'none' ? { stage: worded.stage, stage_source: worded.source } : {}) });
  }
  if (!events.length) throw new NoHistoryError(PROVIDER, undefined, { reason: 'listed' });

  // Newest first, as the page lists them; the reply's order breaks ties.
  events.sort((a, b) => (a.local_time! < b.local_time! ? 1 : a.local_time! > b.local_time! ? -1 : 0));
  const latest = events[0]!;
  const lead = leadingScan(events, statusMap);
  const stage = lead?.stage as Stage | undefined;
  return {
    status: stage ? languageStageStatus(stage) : 'unknown',
    ...(stage ? { current_stage: stage, current_stage_source: lead!.stage_source ?? 'carrier_map' } : {}),
    last_status_text: latest.description!,
    last_update: null,
    last_update_local: latest.local_time!,
    expected_delivery: null,
    events,
  };
}
