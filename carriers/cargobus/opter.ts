/**
 * The Opter transport system's Track & Trace page, `<base>/tt` on a tenant's
 * host. Its script reads a shipment with `GET <base>/tt/api/internal/<number>`,
 * which answers JSON without a session or key. The page's own requests to
 * change a delivery, sign or rate it are never made.
 *
 * The found layout is read from the page's script, as no found reply has been
 * seen: `SearchResults` holds the orders the number found, each with its
 * freight bill (`DEL_FreightBill`), its tracking log (`OrderStatuses`: a status
 * name, a time, the packages it covers) and its delivery progress, and
 * `UnknownSearchResult` a package or freight bill the system scanned without an
 * order. An empty `SearchResults` without one is the page's answer for a
 * number it does not know.
 */
import { normalizeTrackingNumber } from '../../core/detection/index.js';
import { ChallengeError, IndeterminateError, InvalidInputError, NoHistoryError, NotFoundError, SchemaError, TransportError } from '../../core/errors/index.js';
import type { CarrierEvent, CarrierResult } from '../../core/result/index.js';
import { unreadEstimates } from '../../core/result/unread.js';
import { leadingScan } from '../../core/result/unstaged.js';
import { languageStageStatus, type Stage } from '../../core/status/index.js';
import { decodeText, fetchBounded, userAgentOf } from '../../core/transport/index.js';
import { clean, cleanScalar } from '../../core/transport/text.js';
import { isRecord } from '../../core/types.js';
import { opterStage, statusMap } from './status.js';

/** The date layouts a tenant's page declares in its `date-format-holder`. */
export type OpterDateLayout = 'YYYY-MM-DD' | 'DD.MM.YYYY' | 'D.M.YYYY';

export interface OpterTenant {
  readonly carrier: string;
  readonly provider: string;
  /** The tracker's address before `/tt`: `https://<tenant>.opter.cloud`, or a host's `/opter` folder. */
  readonly base: string;
  /** The date layout of the tenant's page, which its tracking log's times are read in besides Opter's own. */
  readonly dateLayout: OpterDateLayout;
}

export interface OpterOptions { fetcher?: typeof fetch; userAgent?: string }

// A reply can carry signatures and delivery photos as base64.
const MAX_BYTES = 8 * 1024 * 1024;
const MAX_ROWS = 300;
const MAX_RESULTS = 20;
// The page takes any freight bill, package or order number; the platform publishes no layout.
const NUMBER = /^(?=[A-Z]*\d)[A-Z0-9]{4,40}$/;
// Opter's documentation shows the log's times as "2022-11-09 10:01"; a tenant's page may declare its own date order.
const DATES: Readonly<Record<OpterDateLayout, RegExp>> = {
  'YYYY-MM-DD': /^(?<year>\d{4})-(?<month>\d{1,2})-(?<day>\d{1,2})$/,
  'DD.MM.YYYY': /^(?<day>\d{1,2})\.(?<month>\d{1,2})\.(?<year>\d{4})$/,
  // Day and month without leading zeros, as `3.3.2026`; the page's date library also reads them with one.
  'D.M.YYYY': /^(?<day>\d{1,2})\.(?<month>\d{1,2})\.(?<year>\d{4})$/,
};
const TIME = /^(\d{1,2}):(\d{2})(?::(\d{2}))?$/;
// The page's delivery progress: 0 editable, 1 in progress, 2 delivered, 3 missed, 4 unknown.
const DELIVERED = 2;
const CHALLENGE = /<title>\s*(?:Just a moment|Attention Required)|_cf_chl_opt|cf-turnstile|captcha|access denied/i;

/** A number on an Opter tracker: letters and digits, without spaces. */
export function normalizeOpterNumber(raw: string, provider: string): string {
  const number = typeof raw === 'string' && raw.length <= 64 ? normalizeTrackingNumber(raw) : '';
  if (!NUMBER.test(number)) throw new InvalidInputError(provider, `${provider} numbers are 4 to 40 letters and digits`);
  return number;
}

/** A row's time as a wall clock, from Opter's layout or the tenant's. */
export function opterWallClock(value: unknown, tenant: OpterTenant): string {
  const [date = '', time = '', ...rest] = clean(value, 40).split(' ');
  const day = DATES['YYYY-MM-DD'].exec(date) ?? DATES[tenant.dateLayout].exec(date);
  const clock = TIME.exec(time);
  if (!day?.groups || !clock || rest.length) throw new SchemaError(tenant.provider, `${tenant.provider} returned an invalid row time`);
  const [year, month, dayOfMonth] = [day.groups.year, day.groups.month, day.groups.day].map(Number) as [number, number, number];
  const [hour, minute, second] = [clock[1], clock[2], clock[3] ?? '0'].map(Number) as [number, number, number];
  const at = new Date(Date.UTC(year, month - 1, dayOfMonth, hour, minute, second));
  if (at.getUTCFullYear() !== year || at.getUTCMonth() !== month - 1 || at.getUTCDate() !== dayOfMonth
    || at.getUTCHours() !== hour || at.getUTCMinutes() !== minute || at.getUTCSeconds() !== second) {
    throw new SchemaError(tenant.provider, `${tenant.provider} returned an invalid row time`);
  }
  return at.toISOString().slice(0, 19);
}

const sameNumber = (value: unknown, number: string): boolean => normalizeTrackingNumber(cleanScalar(value, 64)) === number;

function list(value: unknown, provider: string): unknown[] {
  if (value == null) return [];
  if (!Array.isArray(value) || value.length > MAX_ROWS) throw new SchemaError(provider, `${provider} returned an invalid tracking log`);
  return value;
}

function records(value: unknown, provider: string): Record<string, unknown>[] {
  return list(value, provider).map((item) => {
    if (!isRecord(item)) throw new SchemaError(provider, `${provider} returned an invalid tracking row`);
    return item;
  });
}

interface Row { readonly local_time: string; readonly description: string; readonly podName: string }

/**
 * A tracking log's rows newest first, each a wall clock, the status name as the page shows it and
 * the name on its proof of delivery. The driver or vehicle (`Resource`), the proof of delivery's
 * signature, photo, comment and remark and the scan's position are not kept.
 */
function logRows(value: unknown, tenant: OpterTenant): Row[] {
  const read = records(value, tenant.provider).flatMap((row) => {
    const description = clean(row.Status, 200);
    return description ? [{ local_time: opterWallClock(row.DateAndTime, tenant), description, podName: clean(row.POD_Name, 120) }] : [];
  });
  // The documentation shows the log oldest first; a list that runs that way is reversed before the
  // sort, so rows of one clock keep the carrier's order.
  const oldestFirst = read.length > 1 && read[0]!.local_time <= read.at(-1)!.local_time;
  return (oldestFirst ? read.reverse() : read).sort((left, right) => right.local_time.localeCompare(left.local_time));
}

/** The package numbers an order's log lists. */
function packageIds(value: unknown, provider: string): unknown[] {
  return records(value, provider).flatMap((row) => list(row.Packages, provider).map((item) => (isRecord(item) ? item.PAC_PackageId : undefined)));
}

function result(rows: readonly Row[], extra: { delivered?: boolean; eta?: unknown } = {}): CarrierResult {
  const seen = new Set<string>();
  const scans: CarrierEvent[] = rows.flatMap(({ local_time, description }) => {
    const key = JSON.stringify([local_time, description]);
    if (seen.has(key)) return [];
    seen.add(key);
    const staged = opterStage(description);
    return [{ local_time, description, ...(staged ? { stage: staged.stage, stage_source: staged.source } : {}) }];
  });
  const lead = leadingScan(scans, statusMap);
  let stage = lead?.stage as Stage | undefined;
  let source = lead?.stage_source ?? 'carrier_map';
  // The page marks the order delivered by its progress, whatever the office named the proof of delivery.
  if (extra.delivered && stage !== 'delivered') [stage, source] = ['delivered', 'carrier_map'];
  // The name on the newest delivery's proof of delivery.
  const signedBy = stage === 'delivered' ? rows.find((row) => row.podName && opterStage(row.description)?.stage === 'delivered')?.podName : undefined;
  const latest = scans[0]!;
  return {
    status: stage ? languageStageStatus(stage) : 'unknown',
    ...(stage ? { current_stage: stage, current_stage_source: source } : {}),
    last_status_text: latest.description!,
    last_update: null,
    last_update_local: latest.local_time!,
    expected_delivery: null,
    ...(signedBy ? { signed_by: signedBy } : {}),
    // The estimate is a text the office writes, which the page shows as HTML; its shape is not known.
    ...unreadEstimates({ EstimatedTimeOfArrival: typeof extra.eta === 'string' ? extra.eta.replace(/<[^>]*>/g, '') : null }),
    events: scans,
  };
}

/**
 * Who sent the order and who it goes to, only while the office's page shows their panels: `IOS_TTShowAddresses` opens
 * both, a delivered order keeps them under `IOS_TTShowAddressesAfterDelivered`, and `IOS_TTHideReceiver` closes the
 * recipient's. The sender's own address is never read.
 */
function parties(order: Record<string, unknown>): Pick<CarrierResult, 'sender_name' | 'receiver_name' | 'receiver_address'> {
  const sender = clean(order.From_Name, 120);
  const receiver = clean(order.To_Name, 120);
  const address = [clean(order.To_Street, 200), clean(order.To_ZipAndCity, 120)].filter(Boolean).join('\n');
  const shown = order.IOS_TTShowAddresses === true
    && (order.DeliveryProgress !== DELIVERED || order.IOS_TTShowAddressesAfterDelivered === true);
  const receiverShown = shown && order.IOS_TTHideReceiver !== true;
  return {
    ...(shown && sender ? { sender_name: sender } : {}),
    ...(receiverShown && receiver ? { receiver_name: receiver } : {}),
    ...(receiverShown && address ? { receiver_address: address } : {}),
  };
}

/** An order the number found, by its freight bill or one of its packages. */
function readOrder(order: Record<string, unknown>, tenant: OpterTenant): CarrierResult {
  const rows = logRows(order.OrderStatuses, tenant);
  if (!rows.length) throw new NoHistoryError(tenant.provider, `${tenant.provider} lists the shipment without a tracking log`, { reason: 'listed' });
  return { ...result(rows, { delivered: order.DeliveryProgress === DELIVERED, eta: order.EstimatedTimeOfArrival }), ...parties(order) };
}

/** A package or freight bill the system scanned without an order, which the page lists with its scans. */
function readUnknown(unknown: Record<string, unknown>, number: string, tenant: OpterTenant): CarrierResult {
  const { provider } = tenant;
  // The page shows the first package's scans and the freight bill's.
  const [first] = records(unknown.PackageStatuses, provider);
  const rows = [...logRows(first?.Statuses, tenant), ...logRows(unknown.OrderStatuses, tenant)]
    .sort((left, right) => right.local_time.localeCompare(left.local_time));
  if (!rows.length) throw new NotFoundError(provider, `${provider} has no shipment under this number`);
  if (![unknown.PAC_PackageId, unknown.DEL_FreightBill].some((value) => sameNumber(value, number))) {
    throw new IndeterminateError(provider, `${provider} listed scans under another number`);
  }
  return result(rows);
}

/** One reply of `/tt/api/internal/<number>`: the order the number found, its scans, or no shipment. */
export function parseOpterReply(body: string, raw: string, tenant: OpterTenant): CarrierResult {
  const { provider } = tenant;
  const number = normalizeOpterNumber(raw, provider);
  let reply: unknown;
  try {
    reply = JSON.parse(body);
  } catch (cause) {
    if (CHALLENGE.test(body.slice(0, 64_000))) throw new ChallengeError(provider, `${provider} answered with a browser check`, { cause });
    throw new SchemaError(provider, `${provider} answered with a page instead of its tracking JSON`, { cause });
  }
  if (!isRecord(reply) || !Array.isArray(reply.SearchResults) || reply.SearchResults.length > MAX_RESULTS) {
    throw new SchemaError(provider, `${provider} returned a reply without its search results`);
  }
  const orders = reply.SearchResults.map((order) => {
    if (!isRecord(order)) throw new SchemaError(provider, `${provider} returned an invalid search result`);
    return order;
  });
  if (!orders.length) {
    if (reply.UnknownSearchResult == null) throw new NotFoundError(provider, `${provider} has no shipment under this number`);
    if (!isRecord(reply.UnknownSearchResult)) throw new SchemaError(provider, `${provider} returned an invalid search result`);
    return readUnknown(reply.UnknownSearchResult, number, tenant);
  }
  // The page also finds an order by its own number or a reference the reply does not repeat.
  const bound = orders.filter((order) => sameNumber(order.DEL_FreightBill, number)
    || packageIds(order.OrderStatuses, provider).some((id) => sameNumber(id, number)));
  if (bound.length !== 1) {
    throw new IndeterminateError(provider, bound.length ? `${provider} found several shipments under this number`
      : `${provider} found a shipment the reply does not bind to this number`);
  }
  return readOrder(bound[0]!, tenant);
}

/** The terminology the reply asks the page to search again in, as the page then does once. */
function terminology(body: string): number | undefined {
  try {
    const reply: unknown = JSON.parse(body);
    if (!isRecord(reply) || reply.ChangeTerminology !== true) return undefined;
    const id = reply.DTT_Id;
    return typeof id === 'number' && Number.isSafeInteger(id) && id > 0 ? id : undefined;
  } catch {
    return undefined;
  }
}

/**
 * One lookup: the page's request for the number, then once more in the terminology the reply asks
 * for, as the page does when it reloads with it. Both share `timeoutMs`.
 */
export async function readOpter(number: string, tenant: OpterTenant, options: OpterOptions, signal: AbortSignal,
  timeoutMs: number): Promise<CarrierResult> {
  const { provider, base } = tenant;
  const deadline = Date.now() + timeoutMs;
  const get = async (path: string) => {
    const { response, bytes } = await fetchBounded(`${base}/tt/api/internal/${path}`, { signal, headers: {
      Accept: 'application/json, text/javascript, */*; q=0.01', 'X-Requested-With': 'XMLHttpRequest', 'User-Agent': userAgentOf(options.userAgent),
    } }, { provider, fetcher: options.fetcher, maxBytes: MAX_BYTES, timeoutMs: Math.max(1, deadline - Date.now()), redirect: 'manual',
      allowHttpStatuses: [301, 302, 303, 307, 308, 400, 404, 405, 410] });
    signal.throwIfAborted();
    // Anything but HTTP 200 is a moved route or a request the server now refuses.
    if (response.status !== 200) throw new TransportError(provider, `${provider} tracking lookup is unavailable`, { status: response.status });
    return decodeText(bytes, 'utf-8');
  };
  const path = encodeURIComponent(number);
  let body = await get(path);
  const dtt = terminology(body);
  if (dtt !== undefined) body = await get(`${path}/${dtt}`);
  return parseOpterReply(body, number, tenant);
}
