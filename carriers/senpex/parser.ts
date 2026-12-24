/**
 * Senpex's tracking page at web.senpex.com/t2/<id>. Its script posts a one-item list to
 * `be-services.senpex.com/webservices/?service=GetPackDetailsByGuid&api_version=4&module=tracking` with the path's
 * value as `pack_guid`, which answers `{code, msgtext, data}`. With `code` "0" the page draws the first entry of
 * `data`: its status text (`status_sender`), shown while `pack_status` is set, then the driver, the package, the
 * pick-up time, the addresses and phones on the route and the courier's photos. A `code` "0" with no entry is the
 * page's "Tracking ID not found"; for an id it does not hold the service answers `code` "-378", "Pack not found by
 * guid", which the page shows before going back to the form. Any other code is a failure the page shows as it is.
 *
 * Senpex's public API documentation lists the order statuses `pack_status` takes, with the text `status_sender`
 * gives for each, and the history an order's details carry when asked for it: `history` rows of `pack_status`,
 * `operation_date` and `operation_name`. The page asks for that history without drawing it; the adapter reads it when
 * it comes. The order's contents, prices and photos are not read.
 */
import { IndeterminateError, InvalidInputError, NoHistoryError, NotFoundError, SchemaError } from '../../core/errors/index.js';
import { courierFields } from '../../core/result/courier.js';
import type { CarrierEvent, CarrierResult } from '../../core/result/index.js';
import { classifyWording, languageStageStatus, type Stage } from '../../core/status/index.js';
import { cleanScalar } from '../../core/transport/text.js';
import { isRecord } from '../../core/types.js';
import { SENPEX_GUID, senpexId, squeezeSenpexId } from './number.js';

export const PROVIDER = 'Senpex';
export const SENPEX_MAX_BYTES = 1024 * 1024;
const MAX_ROWS = 300;
// "2021-04-03 01:11:46", as the documentation writes `operation_date`; a T, no seconds or fractions also read.
const CLOCK = /^(\d{4})-(\d{1,2})-(\d{1,2})[ T](\d{1,2}):(\d{2})(?::(\d{2}))?(?:\.\d{1,6})?$/;

/** The order statuses of Senpex's API documentation, by `pack_status`, with the stage each one means. */
export const SENPEX_STATUSES: ReadonlyMap<string, Stage> = new Map([
  ['0', 'pending'], // Draft Order: saved, not placed.
  ['5', 'pending'], // Waiting for pay.
  ['7', 'registered'], // Scheduled order: placed for a later date and time.
  ['8', 'pending'], // Repeated order: the root of a series of scheduled orders, not a delivery itself.
  ['10', 'registered'], // Paid order.
  ['20', 'registered'], // Courier selected.
  ['22', 'registered'], // Started working: the courier is on the way to the pick-up.
  ['25', 'registered'], // Arrived to pickup location.
  ['30', 'out_for_delivery'], // Item in transit: picked up, the courier on the way to the drop-off.
  ['35', 'out_for_delivery'], // Arrived to drop-off location: the courier is there.
  ['40', 'delivered'], // Item is delivered.
  ['50', 'failed_attempt'], // Item not given: not delivered.
  ['90', 'exception'], // Reported order: an incident was reported.
  ['100', 'exception'], // Cancelled order.
  ['200', 'exception'], // Read as cancelled with 100 by the site's order pages; not in the documentation.
]);

const text = (value: unknown, max: number) => cleanScalar(value, max);
const pad = (value: string | undefined) => (value ?? '0').padStart(2, '0');

/** A Senpex tracking id: the path segment of its tracking link, a GUID in capitals with its hyphens, else in lower case. */
export function normalizeSenpexNumber(raw: string): string {
  const id = senpexId(raw);
  if (!id) throw new InvalidInputError(PROVIDER, `${PROVIDER} tracking ids are 4 to 64 letters, digits and hyphens`);
  return id;
}

/** A status code as the service writes it, a string or a number, or '' when it gives none. */
function statusCode(value: unknown): string {
  const code = text(value, 10);
  if (code && !/^\d{1,4}$/.test(code)) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid status code`);
  return code ? String(Number(code)) : '';
}

/** A code's stage by the documentation's list, else its text's by the shared wording rules. */
function staged(code: string, wording: string): { stage: Stage; stage_source: string } | undefined {
  const mapped = code ? SENPEX_STATUSES.get(code) : undefined;
  if (mapped) return { stage: mapped, stage_source: 'carrier_map' };
  if (!wording) return undefined;
  const worded = classifyWording(wording, 'in_transit');
  return worded.source === 'none' ? undefined : { stage: worded.stage, stage_source: worded.source };
}

/** A history row's wall clock. Neither the page nor the documentation gives a zone. */
function wallClock(value: unknown): string {
  const match = CLOCK.exec(text(value, 40));
  if (!match) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid history time`);
  const [year, month, day, hour, minute] = match.slice(1, 6).map(Number) as [number, number, number, number, number];
  const second = Number(match[6] ?? 0);
  const date = new Date(Date.UTC(year, month - 1, day, hour, minute, second));
  if (date.getUTCMonth() !== month - 1 || date.getUTCDate() !== day || date.getUTCHours() !== hour || minute > 59 || second > 59) {
    throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid history time`);
  }
  return `${match[1]}-${pad(match[2])}-${pad(match[3])}T${pad(match[4])}:${match[5]}:${pad(match[6])}`;
}

/** The history rows of an entry, newest first, or none when the entry has no history. */
function historyOf(entry: Record<string, unknown>): CarrierEvent[] {
  const rows = entry.history ?? [];
  if (!Array.isArray(rows) || rows.length > MAX_ROWS) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid history`);
  const seen = new Set<string>();
  const kept: { event: CarrierEvent; index: number }[] = [];
  for (const [index, row] of (rows as unknown[]).entries()) {
    if (!isRecord(row)) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid history row`);
    const description = text(row.operation_name, 300);
    if (!description) continue;
    const local = wallClock(row.operation_date);
    const code = statusCode(row.pack_status);
    const key = JSON.stringify([local, description, code]);
    if (seen.has(key)) continue;
    seen.add(key);
    kept.push({ index, event: { local_time: local, description, ...(code ? { provider_code: code } : {}), ...(staged(code, description) ?? {}) } });
  }
  // Newest first. The documentation lists the oldest first, so rows of one clock go the other way.
  kept.sort((a, b) => b.event.local_time!.localeCompare(a.event.local_time!) || b.index - a.index);
  return kept.map(({ event }) => event);
}

const PHONE = /^[+\d .()-]+$/;

/**
 * The sender, the courier the page draws with their phone, and the recipient and drop-off. An order with several
 * drop-offs has no single recipient.
 */
function people(entry: Record<string, unknown>): Partial<CarrierResult> {
  const sender = text(entry.sender_name, 160);
  const route: unknown = Array.isArray(entry.routes) && entry.routes.length === 1 ? entry.routes[0] : undefined;
  const receiver = isRecord(route) ? text(route.rec_name, 160) : '';
  const address = isRecord(route) ? text(route.route_to_text, 300) : '';
  const name = text(`${text(entry.accepted_courier_name, 80)} ${text(entry.accepted_courier_surname, 80)}`, 160);
  const phone = text(entry.accepted_courier_cell, 40), digits = phone.replace(/\D/g, '').length;
  return { ...(sender ? { sender_name: sender } : {}), ...(receiver ? { receiver_name: receiver } : {}), ...(address ? { receiver_address: address } : {}),
    ...(name ? courierFields([{ name, ...(PHONE.test(phone) && digits >= 7 && digits <= 15 ? { phone } : {}) }]) : {}) };
}

/** The service's answer for one id: the page's status, with the history when it comes. */
export function parseSenpexReply(body: string, raw: string): CarrierResult {
  const id = normalizeSenpexNumber(raw);
  let reply: unknown;
  try {
    reply = JSON.parse(body.trim());
  } catch {
    throw new SchemaError(PROVIDER, `${PROVIDER} returned a reply that is not its tracking JSON`);
  }
  if (!isRecord(reply) || !('code' in reply)) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid reply`);
  const code = text(reply.code, 20);
  if (code === '-378' || reply.short === 'PackGuidNotFound') throw new NotFoundError(PROVIDER, `${PROVIDER} has no delivery under this id`);
  if (code !== '0') throw new IndeterminateError(PROVIDER, `${PROVIDER} did not complete the lookup`);
  if (!Array.isArray(reply.data)) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid reply`);
  if (!reply.data.length) throw new NotFoundError(PROVIDER, `${PROVIDER} has no delivery under this id`);
  const entry: unknown = reply.data[0];
  if (!isRecord(entry)) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid entry`);
  // The page shows the id from its path. An entry that names an id of the kind asked, a GUID or a code, must name it.
  const keys = SENPEX_GUID.test(squeezeSenpexId(id)) ? ['pack_guid', 'guid'] : ['tracking_code'];
  const named = keys.map((key) => squeezeSenpexId(text(entry[key], 80))).filter(Boolean);
  if (named.length && !named.includes(squeezeSenpexId(id))) throw new IndeterminateError(PROVIDER, `${PROVIDER} answered for another delivery`);

  const current = statusCode(entry.pack_status);
  const wording = text(entry.status_sender, 200) || text(entry.order_status_text, 200);
  const stage = staged(current, wording);
  const events = historyOf(entry);
  const latest = events[0];
  if (!latest && !wording && !stage) throw new NoHistoryError(PROVIDER, undefined, { reason: 'listed' });
  // The page's status is the delivery's own: it stands over the history's newest row.
  const lead = stage ?? (latest?.stage ? { stage: latest.stage as Stage, stage_source: latest.stage_source ?? 'carrier_map' } : undefined);
  return {
    status: lead ? languageStageStatus(lead.stage) : 'unknown',
    ...(lead ? { current_stage: lead.stage, current_stage_source: lead.stage_source } : {}),
    last_status_text: wording || latest?.description || null,
    last_update: null,
    ...(latest ? { last_update_local: latest.local_time! } : { summary_only: true, ...(current ? { provider_code: current } : {}) }),
    expected_delivery: null,
    ...people(entry),
    events,
  };
}
