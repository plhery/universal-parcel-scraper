/**
 * Maple Logistics's tracker: the `checkHistory` server action of the tracking page at www.25431010.tw, a Next.js
 * app. The page calls it with the number typed in and gets `{barcode12, history}`: the parcel's twelve-digit barcode
 * and its steps, each with a state (`state`), a time with Taiwan's offset (`record_at`) and, after a hand-off, the
 * other carrier (`outsource_company`) and its number (`barcode`). A number the tracker does not find, or whose check
 * digit fails, makes the action throw: the reply holds only an error digest, as for any server fault, and the page
 * shows it as no such barcode.
 */
import { carrierIdFromName } from '../../core/catalog/hints.js';
import { detectCarrierMatch, normalizeTrackingNumber } from '../../core/detection/index.js';
import { ChallengeError, IndeterminateError, InvalidInputError, NoHistoryError, SchemaError } from '../../core/errors/index.js';
import type { CarrierEvent, CarrierResult } from '../../core/result/index.js';
import { leadingScan } from '../../core/result/unstaged.js';
import { classifyWording, languageStageStatus, type Stage } from '../../core/status/index.js';
import { clean } from '../../core/transport/index.js';
import { isRecord } from '../../core/types.js';
import { mapleStage, statusMap } from './status.js';

export const PROVIDER = 'Maple Logistics';
export const CARRIER = 'maple-logistics';
// A parcel's reply is about a kilobyte.
export const MAPLE_MAX_BYTES = 256 * 1024;
// The page's form takes 10 to 12 characters: an older waybill's ten digits, or the barcode with or without its check digit.
const NUMBER = /^\d{10,12}$/;
const CLOCK = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?(?:Z|[+-]\d{2}:\d{2})$/;
const MAX_STEPS = 300;
// Bot checks a CDN or a firewall could put in place of the reply.
const CHALLENGE = /_cf_chl_opt|cf-turnstile|<title>\s*Just a moment|_Incapsula_Resource|<title>\s*Attention Required/i;
// Digests Next gives its own redirect and not-found signals, which an action's caller follows rather than shows.
const NEXT_CONTROL = /^NEXT_(?:REDIRECT|NOT_FOUND|HTTP_ERROR_FALLBACK)/;

/** The tracker no longer has the action asked: the site was built again, so its id is read from the page anew. */
export class UnknownActionError extends SchemaError {
  constructor() {
    super(PROVIDER, 'Maple Logistics no longer knows the action asked: the tracking lookup changed');
    this.name = 'UnknownActionError';
  }
}

/** Whether a page is a CDN's or firewall's browser check. */
export function isChallengePage(html: string): boolean {
  return CHALLENGE.test(html.slice(0, 64_000));
}

/** A number Maple Logistics's tracker takes: ten to twelve digits, without spaces or hyphens. */
export function normalizeMapleNumber(raw: string): string {
  const number = typeof raw === 'string' && raw.length <= 64 ? normalizeTrackingNumber(raw) : '';
  if (!NUMBER.test(number)) throw new InvalidInputError(PROVIDER, 'Maple Logistics numbers are ten to twelve digits');
  return number;
}

// Row tags whose payload gives its length in bytes, as hex before a comma, and ends without a line feed: text, and
// typed arrays.
const LENGTH_TAGS = new Set([...'TAOoUSsLlGgMmV'].map((tag) => tag.charCodeAt(0)));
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
    throw new SchemaError(PROVIDER, 'Maple Logistics returned an unreadable reply', { cause });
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
 * The rows of a React Server Components reply by id. A text row ends where its byte length does, so rows are read
 * by length, not split at line feeds. Hint and module rows are skipped.
 */
function flightRows(bytes: Uint8Array): Map<string, Row> {
  const rows = new Map<string, Row>();
  let at = 0;
  while (at < bytes.length) {
    if (bytes[at] === LINE_FEED) { at += 1; continue; }
    const colon = bytes.indexOf(COLON, at);
    const id = colon < 0 ? '' : ascii(bytes.subarray(at, Math.min(colon, at + 9)));
    // Hint rows (`:HL[…]`) have no id.
    if (colon < 0 || (id !== '' && !/^[0-9a-f]{1,8}$/.test(id))) throw new SchemaError(PROVIDER, 'Maple Logistics returned an unreadable reply');
    at = colon + 1;
    if (id !== '' && LENGTH_TAGS.has(bytes[at]!)) {
      const comma = bytes.indexOf(COMMA, at);
      const length = comma < 0 ? '' : ascii(bytes.subarray(at + 1, Math.min(comma, at + 10)));
      if (!/^[0-9a-f]{1,8}$/.test(length)) throw new SchemaError(PROVIDER, 'Maple Logistics returned an unreadable reply');
      const end = comma + 1 + parseInt(length, 16);
      if (end > bytes.length) throw new SchemaError(PROVIDER, 'Maple Logistics returned a truncated reply');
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
    throw new SchemaError(PROVIDER, 'Maple Logistics returned an unreadable reply', { cause });
  }
}

/**
 * What the page's server action returned. Row 0 names the row that holds it, as `{"a":"$@1",…}`; a thrown action
 * leaves an error row there instead. The result is plain JSON whose strings Flight escapes: `$$` for a leading
 * dollar, `$undefined` for an absent value, and a text row for a long string.
 */
function actionResult(bytes: Uint8Array): unknown {
  const rows = flightRows(bytes);
  const head = parsedRow(rows.get('0'));
  const pointer: unknown = isRecord(head) ? head.a : undefined;
  const target = typeof pointer === 'string' ? /^\$@([0-9a-f]{1,8})$/.exec(pointer)?.[1] : undefined;
  if (target === undefined) throw new SchemaError(PROVIDER, 'Maple Logistics returned a reply without its lookup result');
  const found = rows.get(target);
  if (found?.kind === 'error') {
    if (NEXT_CONTROL.test(found.digest)) throw new SchemaError(PROVIDER, 'Maple Logistics redirected or dropped its tracking page');
    // The tracker throws for an unknown number, a failed check digit and a fault alike, with nothing to tell them apart.
    throw new IndeterminateError(PROVIDER, 'Maple Logistics found no parcel under this number, or could not complete the lookup');
  }
  if (found?.kind !== 'json') throw new SchemaError(PROVIDER, 'Maple Logistics returned a reply without its lookup result');
  let nodes = 0;
  const resolve = (node: unknown, depth: number): unknown => {
    nodes += 1;
    if (nodes > 50_000 || depth > 16) throw new SchemaError(PROVIDER, 'Maple Logistics returned an oversized reply');
    if (typeof node === 'string') {
      if (!node.startsWith('$')) return node;
      if (node.startsWith('$$')) return node.slice(1);
      if (node === '$undefined') return undefined;
      const text = rows.get(/^\$([0-9a-f]{1,8})$/.exec(node)?.[1] ?? '');
      if (text?.kind === 'text') return text.text;
      throw new SchemaError(PROVIDER, 'Maple Logistics returned an unexpected value');
    }
    if (Array.isArray(node)) return node.map((child: unknown) => resolve(child, depth + 1));
    if (isRecord(node)) return Object.fromEntries(Object.entries(node).map(([key, child]) => [key, resolve(child, depth + 1)]));
    return node;
  };
  return resolve(parsedRow(found), 0);
}

/**
 * The action's reply as the transport read it: a Flight stream, or a page in its place. A page is a browser check,
 * or Next's answer to an action it no longer has.
 */
export function readActionReply(bytes: Uint8Array, contentType: string | null): unknown {
  if (!/^text\/x-component\b/i.test(contentType ?? '')) {
    const head = decode(bytes.subarray(0, 64_000));
    if (isChallengePage(head)) throw new ChallengeError(PROVIDER, 'Maple Logistics answered with a browser check');
    if (/^\s*</.test(head)) throw new UnknownActionError();
    throw new SchemaError(PROVIDER, 'Maple Logistics returned an unexpected reply');
  }
  return actionResult(bytes);
}

/** An optional text field; anything but a string is a changed reply. */
function text(record: Record<string, unknown>, key: string, maxLength = 300): string {
  const value = record[key];
  if (value === null || value === undefined) return '';
  if (typeof value !== 'string') throw new SchemaError(PROVIDER, `Maple Logistics returned an invalid ${key}`);
  return clean(value, maxLength);
}

/** Whether the barcode answered is the number asked: the same twelve digits, or the waybill's digits before its check digit. */
function answers(barcode: string, number: string): boolean {
  if (barcode === number) return true;
  return /^\d{12}$/.test(barcode) && number.length < 12 && barcode.slice(11 - number.length, 11) === number;
}

/** The other carrier and its number, when a step names a carrier the catalog tracks and the number is one of its own. */
function handoff(steps: Record<string, unknown>[], own: string): { delivery_carrier: string; delivery_tracking_number: string } | null {
  for (const step of [...steps].reverse()) {
    const name = text(step, 'outsource_company', 64);
    const number = normalizeTrackingNumber(text(step, 'barcode', 64));
    const partner = name ? carrierIdFromName(name) : undefined;
    if (!partner || partner === CARRIER || !number || number === own || !/^[A-Z0-9]{6,40}$/.test(number)) continue;
    if ((detectCarrierMatch(number).candidates as string[]).includes(partner)) return { delivery_carrier: partner, delivery_tracking_number: number };
  }
  return null;
}

function stageOf(state: string): Pick<CarrierEvent, 'stage' | 'stage_source'> {
  const mapped = mapleStage(state);
  if (mapped) return { stage: mapped, stage_source: 'carrier_map' };
  const worded = classifyWording(state, 'in_transit');
  return worded.source === 'none' ? {} : { stage: worded.stage, stage_source: worded.source };
}

/** The action's result for one number: its steps newest first, each at the instant its offset gives. */
export function parseMapleHistory(reply: unknown, raw: string): CarrierResult {
  const number = normalizeMapleNumber(raw);
  if (!isRecord(reply)) throw new SchemaError(PROVIDER, 'Maple Logistics returned an invalid lookup result');
  if (!answers(text(reply, 'barcode12', 40), number)) throw new IndeterminateError(PROVIDER, 'Maple Logistics did not answer with the number asked');
  const history = reply.history;
  if (!Array.isArray(history) || history.length > MAX_STEPS || !history.every(isRecord)) {
    throw new SchemaError(PROVIDER, 'Maple Logistics returned an invalid history');
  }
  const seen = new Set<string>();
  const events: CarrierEvent[] = [];
  for (const step of history) {
    const state = text(step, 'state', 200);
    if (!state) continue;
    const clock = text(step, 'record_at', 40);
    const at = CLOCK.test(clock) ? Date.parse(clock) : NaN;
    if (!Number.isFinite(at)) throw new SchemaError(PROVIDER, 'Maple Logistics returned an invalid step time');
    const time = new Date(at).toISOString();
    const key = JSON.stringify([time, state]);
    if (seen.has(key)) continue;
    seen.add(key);
    events.push({ time, description: state, ...stageOf(state) });
  }
  if (!events.length) throw new NoHistoryError(PROVIDER, 'Maple Logistics lists the parcel without steps', { reason: 'listed' });
  // Newest first; steps at the same instant keep the reply's order, oldest first, so the later one leads.
  const ordered = events.map((event, index) => ({ event, index }))
    .sort((left, right) => right.event.time!.localeCompare(left.event.time!) || right.index - left.index)
    .map(({ event }) => event);
  const lead = leadingScan(ordered, statusMap);
  const stage = lead?.stage as Stage | undefined;
  const latest = ordered[0]!;
  return {
    status: stage ? languageStageStatus(stage) : 'unknown',
    ...(stage ? { current_stage: stage, current_stage_source: lead!.stage_source ?? 'carrier_map' } : {}),
    last_status_text: latest.description!,
    last_update: latest.time!,
    expected_delivery: null,
    events: ordered,
    ...handoff(history, number),
  };
}
