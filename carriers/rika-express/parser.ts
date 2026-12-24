/**
 * RIKA Express-Mail runs on MeaSoft, the courier software whose tracking page frames RIKA's site. MeaSoft documents a
 * tracking request for visitors without an account: `<tracking><extra>{tenant}</extra><orderno>{number}</orderno>
 * </tracking>` posted to its API, answered by `<tracking>` holding the latest `<order>` under that number. The order
 * names itself (`orderno`, `barcode`, `AWB`), carries its current `<status>` and, on MeaSoft's larger plans, a
 * `<statushistory>` of `<status>` scans. Each scan's text is a MeaSoft status code; its attributes give the Russian
 * title, the branch (`eventstore`) and the branch's wall clock (`eventtime`). An unknown number leaves `<tracking>`
 * empty.
 */
import { DateTime } from 'luxon';
import { SaxesParser } from 'saxes';
import { IndeterminateError, InvalidInputError, NoHistoryError, NotFoundError, SchemaError } from '../../core/errors/index.js';
import type { CarrierEvent, CarrierResult } from '../../core/result/index.js';
import { languageStageStatus, type ClassifiedWording, type Stage } from '../../core/status/index.js';
import { clean } from '../../core/transport/text.js';
import { exlineStage } from '../exline-kz/status.js';

export const PROVIDER = 'RIKA Express-Mail';
export const CARRIER = 'rika-express';
export const RIKA_MAX_BYTES = 512 * 1024;
const MAX_SCANS = 500;
// The order numbers RIKA's tracker searches: taken as 4 to 40 letters, digits and hyphens with a digit.
const NUMBER = /^(?=[A-Za-z-]*\d)[A-Za-z0-9-]{4,40}$/;
// "2021-06-02 17:22:00", seconds optional.
const CLOCK = /^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2})(?::(\d{2}))?$/;
const DAY = /^(\d{4}-\d{2}-\d{2})(?:[ T]\d{2}:\d{2}(?::\d{2})?)?$/;
// MeaSoft's way of writing no time.
const NO_TIME = /^0{4}-0{2}-0{2}(?:[ T]0{2}:0{2}(?::0{2})?)?$/;

interface Element { name: string; attributes: Record<string, string>; text: string; children: Element[] }

/** A RIKA order number as typed, without spaces. Its case is kept: MeaSoft searches the number as the sender wrote it. */
export function normalizeRikaNumber(raw: string): string {
  const number = typeof raw === 'string' && raw.length <= 64 ? raw.replace(/\s+/gu, '') : '';
  if (!NUMBER.test(number)) throw new InvalidInputError(PROVIDER, `${PROVIDER} numbers are 4 to 40 letters, digits and hyphens`);
  return number;
}

/** The reply as elements with their attributes; null when it is not one well-formed document within the limits. */
function document(xml: string): Element | null {
  if (new TextEncoder().encode(xml).byteLength > RIKA_MAX_BYTES) return null;
  const invalid = (): never => { throw new SyntaxError('invalid XML'); };
  const parser = new SaxesParser();
  const stack: Element[] = [];
  let root: Element | undefined;
  let count = 0;
  parser.on('error', invalid);
  parser.on('doctype', invalid);
  parser.on('opentag', (tag) => {
    if (++count > 20_000 || stack.length >= 24) invalid();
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

const children = (node: Element, name: string) => node.children.filter((child) => child.name === name);
const value = (node: Element | undefined, max: number) => (node ? clean(node.text, max) : '');
const attribute = (node: Element, name: string, max: number) => clean(node.attributes[name] ?? '', max);
const squeeze = (text: string) => text.replace(/\s+/gu, '').toUpperCase();

/** A scan's `eventtime`: the wall clock of the branch that set the status, as MeaSoft documents it, with no zone. */
function wallClock(raw: string): string | undefined {
  if (!raw || NO_TIME.test(raw)) return undefined;
  const match = CLOCK.exec(raw);
  const local = match ? `${match[1]}-${match[2]}-${match[3]}T${match[4]}:${match[5]}:${match[6] ?? '00'}` : '';
  // Parsing in UTC checks the calendar digits only; Luxon rolls 24:00 over, so only a clock that reads back unchanged is kept.
  const parsed = DateTime.fromISO(local, { zone: 'UTC' });
  if (!parsed.isValid || parsed.toFormat("yyyy-MM-dd'T'HH:mm:ss") !== local) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid scan time`);
  return local;
}

interface Status { code: string; wording: string; local?: string; location: string; staged: ClassifiedWording | null }

/** A `<status>`: its code, its Russian title, its branch and clock. Its `message`, the branch a transfer goes to, is not kept. */
function statusOf(node: Element): Status {
  const code = value(node, 40).toUpperCase();
  if (code && !/^[A-Z_]+$/.test(code)) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid status code`);
  const wording = attribute(node, 'title', 200) || code;
  return { code, wording, local: wallClock(attribute(node, 'eventtime', 32)), location: attribute(node, 'eventstore', 120),
    staged: code ? exlineStage(code, wording) : null };
}

/** The planned delivery day, the receiver's `<date>`; anything but a calendar day is no estimate. */
function plannedDay(order: Element): string | null {
  const receiver = children(order, 'receiver')[0];
  const day = DAY.exec(value(receiver && children(receiver, 'date')[0], 32))?.[1];
  if (!day || day < '2000-01-01') return null;
  return DateTime.fromISO(day, { zone: 'UTC' }).isValid ? day : null;
}

// The codes of the parcel's round: before them the courier named may be the one who collected it.
const ROUND = new Set<string | undefined>(['out_for_delivery', 'failed_attempt', 'ready_for_pickup', 'delivered']);

/**
 * The order's people: the recipient's postcode and town, their instruction to the courier, the courier once the parcel
 * has been out for delivery, who took it, and the weight in kilograms.
 */
function details(order: Element, stage: Stage | undefined, events: readonly CarrierEvent[]): Partial<CarrierResult> {
  const read = (parent: string | null, name: string, max: number) => {
    const node = parent ? children(order, parent)[0] : order;
    return value(node && children(node, name)[0], max);
  };
  const town = read('receiver', 'town', 120);
  const address = town ? [read('receiver', 'zipcode', 20), town].filter(Boolean).join(' ') : '';
  const signer = stage === 'delivered' ? read(null, 'deliveredto', 160) : '';
  const onRound = stage !== 'returned' && events.some((event) => ROUND.has(event.stage));
  const [name, phone] = onRound ? [read('courier', 'name', 120), read('courier', 'phone', 40)] : ['', ''];
  const note = read(null, 'instruction', 300);
  const kilograms = Number(/^\d{1,5}(?:\.\d+)?$/.exec(read(null, 'weight', 16))?.[0] ?? 0);
  return {
    ...(address ? { receiver_address: address } : {}),
    ...(signer ? { signed_by: signer } : {}),
    ...(name ? { courier_name: name, ...(phone ? { courier_phone: phone } : {}) } : {}),
    ...(note ? { delivery_note: note } : {}),
    ...(kilograms > 0 ? { weight_kg: kilograms } : {}),
  };
}

/**
 * MeaSoft's tracking reply for one number. Only an empty `<tracking>` is not found; an error, another number's order
 * or two orders are inconclusive.
 */
export function parseRikaReply(body: string, raw: string): CarrierResult {
  const number = normalizeRikaNumber(raw);
  const root = document(body.replace(/^\uFEFF/, '').trim());
  if (!root) throw new SchemaError(PROVIDER, `${PROVIDER} returned a reply that is not its tracking XML`);
  if (root.name === 'request' && children(root, 'error').length) throw new IndeterminateError(PROVIDER, `${PROVIDER} did not complete the lookup`);
  if (root.name !== 'tracking') throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid reply`);
  if (children(root, 'error').length) throw new IndeterminateError(PROVIDER, `${PROVIDER} did not complete the lookup`);
  if (!root.children.length && !root.text.trim()) throw new NotFoundError(PROVIDER, `${PROVIDER} has no order under this number`);
  const orders = children(root, 'order');
  if (orders.length !== root.children.length || !orders.length) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid reply`);
  if (orders.length > 1) throw new IndeterminateError(PROVIDER, `${PROVIDER} answered with several orders`);
  const order = orders[0]!;
  // The order names itself by its number, barcode and waybill; one must be the number asked.
  const named = [attribute(order, 'orderno', 64), value(children(order, 'barcode')[0], 64), value(children(order, 'AWB')[0], 64)]
    .map(squeeze).filter(Boolean);
  if (!named.length) throw new SchemaError(PROVIDER, `${PROVIDER} returned an order without its number`);
  if (!named.includes(squeeze(number))) throw new IndeterminateError(PROVIDER, `${PROVIDER} answered for another order`);

  const current = children(order, 'status')[0];
  const now = current ? statusOf(current) : null;
  const histories = children(order, 'statushistory');
  if (histories.length > 1) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid history`);
  const rows = histories[0] ? children(histories[0], 'status') : [];
  if (rows.length > MAX_SCANS) throw new SchemaError(PROVIDER, `${PROVIDER} returned an oversized history`);
  // Without a history (MeaSoft's smaller plans), the current status is the one scan.
  const statuses = rows.length ? rows.map(statusOf) : now ? [now] : [];

  const seen = new Set<string>();
  const scans: { event: CarrierEvent; index: number }[] = [];
  statuses.forEach((status, index) => {
    if (!status.local || !status.wording) return;
    const key = JSON.stringify([status.local, status.code, status.wording, status.location]);
    if (seen.has(key)) return;
    seen.add(key);
    scans.push({ index, event: { local_time: status.local, description: status.wording, ...(status.location ? { location: status.location } : {}),
      ...(status.code ? { provider_code: status.code } : {}),
      ...(status.staged ? { stage: status.staged.stage, stage_source: status.staged.source } : {}) } });
  });
  if (!scans.length) throw new NoHistoryError(PROVIDER, undefined, { reason: 'listed' });
  // Newest first by wall clock; of two scans in the same second, the one MeaSoft recorded later comes first.
  scans.sort((a, b) => b.event.local_time!.localeCompare(a.event.local_time!) || b.index - a.index);
  const events = scans.map(({ event }) => event);

  // MeaSoft's current status is the order's state, even when an operator's correction leaves it behind a later scan.
  const scanned = events.find((event) => event.stage);
  const stage = (now?.staged?.stage ?? scanned?.stage) as Stage | undefined;
  const source = now?.staged ? now.staged.source : scanned?.stage_source;
  const latest = events[0]!;
  const planned = plannedDay(order);
  return {
    status: stage ? languageStageStatus(stage) : 'unknown',
    ...(stage ? { current_stage: stage, current_stage_source: source ?? 'carrier_map' } : {}),
    last_status_text: latest.description!,
    last_update: null,
    last_update_local: latest.local_time!,
    expected_delivery: stage === 'delivered' || stage === 'returned' ? null : planned,
    ...details(order, stage, events),
    events,
  };
}
