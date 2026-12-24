/**
 * NETCO POST's tracking page calls its server action `trackLading` with
 * `{ Code, FinishMonth: 3 }`. The action answers `{ success, data }`: `data`
 * is empty for a code it does not hold, else `Data` (the waybill: `Code`,
 * `StatusName`, `ServiceName`, `Weight` and `Unit`, `Number` of pieces,
 * `CreateDate`, `DealineTime` for the expected day and `FinishDate`) and
 * `DataDetail`, its scans (`NoteCustomer`, else `Note`, at `DateTime`). The
 * waybill also names the actual recipient (`CustomerName_Reality`) and their
 * address (`CustomerAddress_Reality`).
 */
import { normalizeTrackingNumber } from '../../core/detection/index.js';
import { ChallengeError, IndeterminateError, InvalidInputError, NoHistoryError, NotFoundError, SchemaError } from '../../core/errors/index.js';
import type { CarrierEvent, CarrierResult } from '../../core/result/index.js';
import { leadingScan } from '../../core/result/unstaged.js';
import { languageStageStatus, type Stage } from '../../core/status/index.js';
import { clean, cleanScalar } from '../../core/transport/index.js';
import { isRecord } from '../../core/types.js';
import { netcoPostStage, statusMap } from './status.js';

export const PROVIDER = 'NETCO POST';
// The action's reply is the result alone: a few kilobytes.
export const NETCO_MAX_BYTES = 512 * 1024;

// The form's example is CRG and nine digits; the adapter takes 6 to 30 letters and digits with a digit.
const NUMBER = /^(?=[A-Z-]*\d)[A-Z0-9-]{6,30}$/;
const MAX_SCANS = 300;
const MAX_ITEMS = 20;
// An ISO clock, with or without seconds, fractions and an offset.
const CLOCK = /^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})(?::(\d{2}))?(?:\.\d{1,7})?(Z|[+-]\d{2}:?\d{2})?$/;
const DAY = /^(\d{4})-(\d{2})-(\d{2})(?:[T ]00:00(?::00(?:\.0{1,7})?)?)?$/;
// Bot checks a CDN or firewall could put in place of the reply.
const CHALLENGE = /<title>\s*(?:Just a moment|Attention Required|Access Denied|Request Rejected)|_cf_chl_opt|cf-turnstile|challenge-platform|captcha/i;
/** Next's notFound() and redirect() travel as error rows, and mean the route changed. */
const NEXT_CONTROL = /^(?:NEXT_NOT_FOUND$|NEXT_HTTP_ERROR_FALLBACK;|NEXT_REDIRECT;)/;

/**
 * The tracker no longer has the action the request named: it answered with
 * Next's reply for an unknown action, or with its page.
 */
export class UnknownActionError extends SchemaError {
  constructor() {
    super(PROVIDER, 'NETCO POST no longer knows the action asked: the tracking lookup changed');
    this.name = 'UnknownActionError';
  }
}

/** Whether a page is a CDN's or firewall's browser check. */
export function isChallengePage(html: string): boolean {
  return CHALLENGE.test(html.slice(0, 64_000));
}

/** A NETCO POST waybill, upper case and without spaces, as the page sends it. */
export function normalizeNetcoNumber(raw: string): string {
  const number = typeof raw === 'string' && raw.length <= 64 ? normalizeTrackingNumber(raw) : '';
  if (!NUMBER.test(number)) throw new InvalidInputError(PROVIDER, 'NETCO POST waybills are 6 to 30 letters and digits');
  return number;
}

// Row tags whose payload gives its length in bytes, as hex before a comma, and
// ends without a line feed: text, and typed arrays.
const LENGTH_TAGS = new Set([...'TAOoUSsLlGgMmV'].map(tag => tag.charCodeAt(0)));
const COLON = 0x3a;
const COMMA = 0x2c;
const LINE_FEED = 0x0a;
const utf8 = new TextDecoder('utf-8', { fatal: true });
const ascii = (bytes: Uint8Array) => String.fromCharCode(...bytes);

type Row = { kind: 'json'; json: string } | { kind: 'text'; text: string } | { kind: 'error'; digest: string };

function decode(bytes: Uint8Array): string {
  try {
    return utf8.decode(bytes);
  } catch (cause) {
    throw new SchemaError(PROVIDER, 'NETCO POST returned an unreadable reply', { cause });
  }
}

/** The digest of an error row; an unreadable one is an empty digest, never a Next signal. */
function errorDigest(json: string): string {
  try {
    const error: unknown = JSON.parse(json);
    return isRecord(error) && typeof error.digest === 'string' ? error.digest : '';
  } catch {
    return '';
  }
}

/**
 * The rows of a React Server Components reply by id. A text row ends where its
 * byte length does, so rows are read by length, not split at line feeds. Hint
 * and module rows are skipped.
 */
function flightRows(bytes: Uint8Array): Map<string, Row> {
  const rows = new Map<string, Row>();
  let at = 0;
  while (at < bytes.length) {
    if (bytes[at] === LINE_FEED) { at += 1; continue; }
    const colon = bytes.indexOf(COLON, at);
    if (colon < 0) throw new SchemaError(PROVIDER, 'NETCO POST returned an unreadable reply');
    const id = ascii(bytes.subarray(at, Math.min(colon, at + 9)));
    // Hint rows (`:HL[…]`) have no id.
    if (id !== '' && !/^[0-9a-f]{1,8}$/.test(id)) throw new SchemaError(PROVIDER, 'NETCO POST returned an unreadable reply');
    at = colon + 1;
    if (id !== '' && LENGTH_TAGS.has(bytes[at]!)) {
      const comma = bytes.indexOf(COMMA, at);
      const length = comma < 0 ? '' : ascii(bytes.subarray(at + 1, Math.min(comma, at + 10)));
      if (!/^[0-9a-f]{1,8}$/.test(length)) throw new SchemaError(PROVIDER, 'NETCO POST returned an unreadable reply');
      const end = comma + 1 + parseInt(length, 16);
      if (end > bytes.length) throw new SchemaError(PROVIDER, 'NETCO POST returned a truncated reply');
      if (bytes[at] === 0x54) rows.set(id, { kind: 'text', text: decode(bytes.subarray(comma + 1, end)) });
      at = end;
      continue;
    }
    const end = bytes.indexOf(LINE_FEED, at);
    const stop = end < 0 ? bytes.length : end;
    const row = decode(bytes.subarray(at, stop));
    at = stop + 1;
    if (id === '') continue;
    if (row.startsWith('E{')) rows.set(id, { kind: 'error', digest: errorDigest(row.slice(1)) });
    else if (/^(?:[[{"\d-]|null$|true$|false$)/.test(row)) rows.set(id, { kind: 'json', json: row });
  }
  return rows;
}

function parsedRow(row: Row | undefined): unknown {
  if (row?.kind !== 'json') return undefined;
  try {
    return JSON.parse(row.json);
  } catch (cause) {
    throw new SchemaError(PROVIDER, 'NETCO POST returned an unreadable reply', { cause });
  }
}

/**
 * What the page's server action returned. Row 0 names the row that holds it,
 * as `{"a":"$@1",…}`; a thrown action leaves an error row there instead. The
 * result is plain JSON whose strings Flight escapes: `$$` for a leading
 * dollar, `$undefined` for an absent value, and a text row for a long string.
 */
export function actionResult(bytes: Uint8Array): unknown {
  const rows = flightRows(bytes);
  const head = parsedRow(rows.get('0'));
  const pointer: unknown = isRecord(head) ? head.a : undefined;
  const target = typeof pointer === 'string' ? /^\$@([0-9a-f]{1,8})$/.exec(pointer)?.[1] : undefined;
  if (target === undefined) throw new SchemaError(PROVIDER, 'NETCO POST returned a reply without its lookup result');
  const found = rows.get(target);
  if (found?.kind === 'error') {
    if (NEXT_CONTROL.test(found.digest)) throw new SchemaError(PROVIDER, 'NETCO POST redirected or dropped its tracking page');
    throw new IndeterminateError(PROVIDER, 'NETCO POST could not complete the lookup');
  }
  if (found?.kind !== 'json') throw new SchemaError(PROVIDER, 'NETCO POST returned a reply without its lookup result');
  let nodes = 0;
  const resolve = (node: unknown, depth: number): unknown => {
    nodes += 1;
    if (nodes > 50_000 || depth > 16) throw new SchemaError(PROVIDER, 'NETCO POST returned an oversized reply');
    if (typeof node === 'string') {
      if (!node.startsWith('$')) return node;
      if (node.startsWith('$$')) return node.slice(1);
      if (node === '$undefined') return undefined;
      const text = rows.get(/^\$([0-9a-f]{1,8})$/.exec(node)?.[1] ?? '');
      if (text?.kind === 'text') return text.text;
      // A Date, a reference to an object or any other Flight value is not what this lookup returns.
      throw new SchemaError(PROVIDER, 'NETCO POST returned an unexpected value');
    }
    if (Array.isArray(node)) return node.map((child: unknown) => resolve(child, depth + 1));
    if (isRecord(node)) return Object.fromEntries(Object.entries(node).map(([key, child]) => [key, resolve(child, depth + 1)]));
    return node;
  };
  return resolve(parsedRow(found), 0);
}

/**
 * The action's reply as the transport read it: a Flight stream, or a page in
 * its place. A page is a browser check, or Next's answer to an action it no
 * longer has.
 */
export function readActionReply(bytes: Uint8Array, contentType: string | null): unknown {
  if (!/^text\/x-component\b/i.test(contentType ?? '')) {
    const head = decode(bytes.subarray(0, 64_000));
    if (isChallengePage(head)) throw new ChallengeError(PROVIDER, 'NETCO POST answered with a browser check');
    if (/^\s*</.test(head)) throw new UnknownActionError();
    throw new SchemaError(PROVIDER, 'NETCO POST returned an unexpected reply');
  }
  return actionResult(bytes);
}

/** An optional text field; a number is read as its digits, anything else is a changed reply. */
function text(record: Record<string, unknown>, key: string, maxLength = 300): string {
  const value = record[key];
  if (value === null || value === undefined) return '';
  if (typeof value === 'number' && Number.isFinite(value)) return String(value);
  if (typeof value !== 'string') throw new SchemaError(PROVIDER, `NETCO POST returned an invalid ${key}`);
  return clean(value, maxLength);
}

/** A clock: an instant when it states its offset, else the wall clock it gives. */
function clockOf(value: string): (Pick<CarrierEvent, 'time' | 'local_time'> & { key: string }) | null {
  const match = CLOCK.exec(value);
  if (!match) return null;
  const [year, month, day, hour, minute] = match.slice(1, 6).map(Number) as [number, number, number, number, number];
  const check = new Date(Date.UTC(year, month - 1, day, hour, minute));
  if (year < 2000 || check.getUTCMonth() !== month - 1 || check.getUTCDate() !== day || check.getUTCHours() !== hour) return null;
  const wall = `${match[1]}-${match[2]}-${match[3]}T${match[4]}:${match[5]}:${match[6] ?? '00'}`;
  if (!match[7]) return { local_time: wall, key: wall };
  const offset = match[7] === 'Z' ? 'Z' : match[7].replace(/^([+-]\d{2}):?(\d{2})$/, '$1:$2');
  const time = new Date(`${wall}${offset}`).toISOString();
  return { time, key: time };
}

/** The expected day, as the page shows it: the date alone. */
function dayOf(value: string): string | null {
  const match = DAY.exec(value) ?? CLOCK.exec(value);
  if (!match) return null;
  const date = new Date(Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3])));
  return date.getUTCDate() === Number(match[3]) && date.getUTCFullYear() >= 2000 ? `${match[1]}-${match[2]}-${match[3]}` : null;
}

/** The waybill's result: its scans newest first, staged by their words, with the waybill's status where no scan has one. */
export function parseNetcoPost(payload: unknown, rawNumber: string): CarrierResult {
  const number = normalizeNetcoNumber(rawNumber);
  if (!isRecord(payload)) throw new SchemaError(PROVIDER, 'NETCO POST returned an invalid reply');
  if (payload.success !== true) throw new IndeterminateError(PROVIDER, 'NETCO POST could not look the waybill up');
  const data = payload.data;
  if (data === null || data === undefined || (isRecord(data) && !Object.keys(data).length)) throw new NotFoundError(PROVIDER);
  if (!isRecord(data)) throw new SchemaError(PROVIDER, 'NETCO POST returned an invalid waybill');
  const items = data.Data ?? [];
  if (!Array.isArray(items) || items.length > MAX_ITEMS || !items.every(isRecord)) throw new SchemaError(PROVIDER, 'NETCO POST returned an invalid waybill');
  // The page shows the first waybill; it must be the one asked for.
  const waybill = items[0];
  if (!waybill) throw new IndeterminateError(PROVIDER, 'NETCO POST answered without the waybill');
  if (normalizeTrackingNumber(text(waybill, 'Code', 64)) !== number) throw new SchemaError(PROVIDER, 'NETCO POST answered for a different waybill');

  const rows = data.DataDetail ?? [];
  if (!Array.isArray(rows) || rows.length > MAX_SCANS) throw new SchemaError(PROVIDER, 'NETCO POST returned invalid scans');
  const seen = new Set<string>();
  const scans: { event: CarrierEvent; key: string; index: number }[] = [];
  rows.forEach((row, index) => {
    if (!isRecord(row)) throw new SchemaError(PROVIDER, 'NETCO POST returned an invalid scan');
    const description = text(row, 'NoteCustomer') || text(row, 'Note');
    if (!description) return;
    const clock = clockOf(text(row, 'DateTime', 40));
    if (!clock) throw new SchemaError(PROVIDER, 'NETCO POST returned an invalid scan time');
    const { key, ...when } = clock;
    const staged = netcoPostStage(description);
    const event: CarrierEvent = { ...when, description, ...(staged ? { stage: staged.stage, stage_source: staged.source } : {}) };
    const identity = JSON.stringify(event);
    if (seen.has(identity)) return;
    seen.add(identity);
    scans.push({ event, key, index });
  });
  const statusName = text(waybill, 'StatusName', 200);
  if (!scans.length && !statusName) throw new NoHistoryError(PROVIDER, undefined, { reason: 'listed' });

  // Newest first; scans at the same clock keep the later one in the reply first.
  scans.sort((left, right) => (left.key < right.key ? 1 : left.key > right.key ? -1 : right.index - left.index));
  const events = scans.map(({ event }) => event);
  const lead = leadingScan(events, statusMap);
  const fromStatus = statusName ? netcoPostStage(statusName) : null;
  // The waybill's status is the page's headline; a scan's own stage stands unless the status settles the waybill.
  const settled = fromStatus && ['delivered', 'returned', 'exception'].includes(fromStatus.stage) ? fromStatus : null;
  const current = settled ?? (lead?.stage ? { stage: lead.stage as Stage, source: lead.stage_source ?? 'carrier_map' } : fromStatus);
  const latest = events[0];
  const service = text(waybill, 'ServiceName', 120);
  const [recipient, address] = [cleanScalar(waybill.CustomerName_Reality, 120), cleanScalar(waybill.CustomerAddress_Reality, 250)];
  const weight = /^kgs?$/i.test(cleanScalar(waybill.Unit, 16)) ? Number(cleanScalar(waybill.Weight, 16)) : 0;
  const expected = current?.stage === 'delivered' ? null : dayOf(text(waybill, 'DealineTime', 40));
  return {
    status: current ? languageStageStatus(current.stage) : 'unknown',
    ...(current ? { current_stage: current.stage, current_stage_source: current.source } : {}),
    last_status_text: statusName || latest!.description!,
    last_update: latest?.time ?? null,
    ...(latest?.local_time ? { last_update_local: latest.local_time } : {}),
    expected_delivery: expected,
    ...(service ? { service_name: service } : {}),
    ...(recipient ? { receiver_name: recipient } : {}),
    ...(address ? { receiver_address: address } : {}),
    ...(weight > 0 && Number.isFinite(weight) ? { weight_kg: weight } : {}),
    events,
  };
}
