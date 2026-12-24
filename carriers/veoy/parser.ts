/**
 * Veøy's page in SmartSys Track and Trace, an OutSystems app at login.smartsys.no. The page's search block asks its
 * `DataAction1` for the consignment a number belongs to (`ConsignmentInfo`: the consignment, the package searched
 * for, the freight order and its status, with pickup and delivery parties), and its events block then asks its own
 * `DataAction1` for the consignment's events (`OutEventList`: `DateTimeOfEvent`, `Title`, `Content`, `PackageNo`, the
 * signer and a map point). A number the tracker does not hold gets OutSystems' empty record, a consignment `Id` of 0,
 * which the page words "Ingen treff", no match.
 *
 * OutSystems sends a date and time with its zone, `Z`; the page's runtime reads one without a zone as a wall clock,
 * and `1900-01-01T00:00:00` as no time at all.
 */
import { DateTime } from 'luxon';
import { normalizeTrackingNumber } from '../../core/detection/index.js';
import { IndeterminateError, InvalidInputError, NoHistoryError, NotFoundError, SchemaError } from '../../core/errors/index.js';
import type { CarrierEvent, CarrierResult } from '../../core/result/index.js';
import { unreadEstimates } from '../../core/result/unread.js';
import { leadingScan } from '../../core/result/unstaged.js';
import { classifyWording, languageStageStatus, type Stage } from '../../core/status/index.js';
import type { CarrierStatusMap } from '../../core/status/statusMap.js';
import { clean } from '../../core/transport/text.js';
import { isRecord } from '../../core/types.js';

export const PROVIDER = 'Veøy';
export const CARRIER = 'veoy';
/** Norway's clock, on which the page shows an instant to a visitor in Norway. */
export const VEOY_ZONE = 'Europe/Oslo';
export const VEOY_MAX_BYTES = 1024 * 1024;
const MAX_EVENTS = 500;
// Veøy publishes no layout: consignment and package numbers, GS1 or its own, 6 to 40 letters and digits with a digit.
const NUMBER = /^(?=[A-Z]*\d)[A-Z0-9]{6,40}$/;
const CLOCK = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.\d{1,7})?(Z|[+-]\d{2}:?\d{2})?$/;
const NO_TIME = /^1900-01-01T00:00:00(?:\.0+)?Z?$/;

/**
 * The freight order's status, by its id in the app's FreightOrderStatus static entity: cancelled 1, rejected 5,
 * draft 10, registered 15, requested 19, confirmed 20, planned 25, picked up 30, loaded on truck 40, in transport 50,
 * at terminal 60, loaded for delivery 80, partly delivered 95 and delivered 99. Partly delivered names no one stage.
 */
const ORDER_STAGES: ReadonlyMap<number, Stage> = new Map([
  [1, 'exception'], [5, 'exception'], [10, 'registered'], [15, 'registered'], [19, 'registered'], [20, 'registered'],
  [25, 'registered'], [30, 'accepted'], [40, 'in_transit'], [50, 'in_transit'], [60, 'in_transit'], [80, 'out_for_delivery'],
  [99, 'delivered'],
]);

/** The names of the app's TypeOfEvent static entity, which an event's `TypeOfEvent` may carry. */
const EVENT_STAGES: ReadonlyMap<string, Stage> = new Map([
  ['NEWORDER', 'registered'], ['EDIOK', 'registered'], ['CONFIRMED', 'registered'], ['PICKUP', 'accepted'],
  ['LOADED', 'in_transit'], ['UNLOADED', 'in_transit'], ['TERMINAL_IN', 'in_transit'], ['TERMINAL_OUT', 'in_transit'],
  ['TERMINAL_AT_AREA', 'in_transit'], ['TERMINAL_IN_DELIVERY', 'in_transit'], ['INTERNALHANDOVERCAR', 'in_transit'],
  ['TERMINAL_OUT_DELIVERY', 'out_for_delivery'], ['DELIVERED', 'delivered'], ['DEVIATION', 'exception'],
]);

/** An event's stage from its type's name; other events go to the shared wording rules. */
export const statusMap: CarrierStatusMap = {
  stage: (code) => EVENT_STAGES.get(String(code ?? '').trim().toUpperCase().replace(/[\s-]+/g, '_')),
  gaps: [],
};

const invalid = (message: string): never => { throw new SchemaError(PROVIDER, message); };
const text = (value: unknown, max: number) => (typeof value === 'string' ? clean(value, max) : '');

/** A Veøy number, upper case and without spaces, as typed in the page's search field. */
export function normalizeVeoyNumber(raw: string): string {
  const number = typeof raw === 'string' && raw.length <= 80 ? normalizeTrackingNumber(raw) : '';
  if (!NUMBER.test(number)) throw new InvalidInputError(PROVIDER, 'Veøy numbers are 6 to 40 letters and digits');
  return number;
}

/** Whether the app says the request named an older version of one of its actions. */
export function apiVersionChanged(payload: unknown): boolean {
  return isRecord(payload) && isRecord(payload.versionInfo) && payload.versionInfo.hasApiVersionChanged === true;
}

/** The `data` of an action's reply: an error the app raised is no answer, a changed action a changed app. */
function dataOf(payload: unknown): Record<string, unknown> {
  if (!isRecord(payload)) return invalid('Veøy returned an invalid reply');
  if (payload.exception !== undefined) throw new IndeterminateError(PROVIDER, "Veøy's tracker answered with an error");
  if (apiVersionChanged(payload)) return invalid("Veøy's tracker no longer takes the version of its page the request named");
  return isRecord(payload.data) ? payload.data : invalid('Veøy returned a reply without data');
}

/** The tenant id the app gives Veøy's tenant GUID. */
export function parseVeoyTenant(payload: unknown): number {
  const id = dataOf(payload).TenantId;
  if (typeof id !== 'number' || !Number.isSafeInteger(id) || id <= 0) return invalid("Veøy's tracker no longer knows Veøy's tenant");
  return id;
}

/** OutSystems' long integers travel as strings of digits. */
function idOf(value: unknown): string {
  const id = typeof value === 'number' && Number.isSafeInteger(value) ? String(value) : typeof value === 'string' ? value.trim() : '';
  return /^\d{1,19}$/.test(id) ? id.replace(/^0+(?=\d)/, '') : invalid('Veøy returned an invalid record id');
}

/** A number and the GS1 forms the tracker may store it in: an SSCC with or without 00, a GSIN with or without 401/402. */
function variants(value: string): string[] {
  const forms = [value];
  if (/^00\d{18}$/.test(value)) forms.push(value.slice(2));
  if (/^\d{18}$/.test(value)) forms.push(`00${value}`);
  if (/^40[12]\d{17}$/.test(value)) forms.push(value.slice(3));
  return forms;
}

/** What the search found for the number: the consignment's id, and the package's number when it found a package. */
export interface VeoyConsignment {
  readonly consignmentId: string;
  readonly isPackageSearch: boolean;
  readonly packageNo: string;
  readonly orderStatus: string;
  readonly orderStage?: Stage;
  /** The sender, the recipient and the delivery address, and the arrival day the consignment gives. */
  readonly details: Pick<CarrierResult, 'sender_name' | 'receiver_name' | 'receiver_address'>;
  readonly eta: string;
}

/** Who sends the consignment, whom it is for and where it is delivered; the consignee where the reply gives no delivery party. */
function detailsOf(consignment: Record<string, unknown>): VeoyConsignment['details'] {
  const lines = (party: string) => [text(consignment[`${party}Address`], 160), text(consignment[`${party}Address2`], 160),
    [text(consignment[`${party}Zip`], 20), text(consignment[`${party}City`], 80)].filter(Boolean).join(' ')].filter(Boolean).join('\n');
  const sender = text(consignment.ConsignorName, 160);
  const recipient = text(consignment.DeliveryName, 160) || text(consignment.ConsigneeName, 160);
  const address = lines('Delivery') || lines('Consignee');
  return { ...(sender ? { sender_name: sender } : {}), ...(recipient ? { receiver_name: recipient } : {}),
    ...(address ? { receiver_address: address } : {}) };
}

/** The search block's reply: the consignment the number belongs to, bound to the whole number. */
export function parseVeoyConsignment(payload: unknown, raw: string): VeoyConsignment {
  const number = normalizeVeoyNumber(raw);
  const data = dataOf(payload);
  const info = isRecord(data.ConsignmentInfo) ? data.ConsignmentInfo : invalid('Veøy returned a reply without its consignment');
  const consignment = isRecord(info.Consignment) ? info.Consignment : invalid('Veøy returned a reply without its consignment');
  const parcel = isRecord(info.Package) ? info.Package : invalid('Veøy returned a reply without its package');
  if (typeof data.IsPackageSearch !== 'boolean') return invalid('Veøy returned a reply without its search kind');
  const consignmentId = idOf(consignment.Id);
  // OutSystems' empty record: the page shows "Ingen treff".
  if (consignmentId === '0') throw new NotFoundError(PROVIDER, 'Veøy has no consignment or package with this number');

  // The consignment's and the package's numbers, in each form the tracker keeps; an answer naming none of them is about another number.
  const known = new Set([
    ...['ConsignmentNo', 'OriginalConsignmentNo', 'ConsignmentNoWithNoAI', 'GS1ConsignmentNo', 'BarCode', 'AWBNo'].map((key) => consignment[key]),
    ...['PackageNo', 'OriginalPackageNo', 'PackageNoWithNoAI', 'GS1PackageNo'].map((key) => parcel[key]),
  ].flatMap((value) => {
    const id = text(value, 80) ? normalizeTrackingNumber(text(value, 80)) : '';
    return id ? variants(id) : [];
  }));
  if (!variants(number).some((form) => known.has(form))) throw new IndeterminateError(PROVIDER, 'Veøy answered for another number');

  const order = isRecord(info.FreightOrderStatus) ? info.FreightOrderStatus : {};
  const orderStage = typeof order.Id === 'number' ? ORDER_STAGES.get(order.Id) : undefined;
  const packageFound = idOf(parcel.Id) !== '0';
  return {
    consignmentId,
    isPackageSearch: data.IsPackageSearch,
    // As the page passes it to its events block: the package found, else the number searched for.
    packageNo: data.IsPackageSearch ? (packageFound ? text(parcel.PackageNo, 80) : number) : '',
    orderStatus: text(order.OrderStatus, 120),
    ...(orderStage ? { orderStage } : {}),
    details: detailsOf(consignment),
    // OutSystems' empty day is none.
    eta: text(consignment.ETA, 40).replace(/^1900-01-01.*$/, ''),
  };
}

/** An event's time: an instant when it states its zone, else a wall clock; OutSystems' empty time is none. */
function readClock(value: unknown): Pick<CarrierEvent, 'time' | 'local_time'> | null {
  const raw = text(value, 40);
  if (NO_TIME.test(raw)) return null;
  const match = CLOCK.exec(raw) ?? invalid('Veøy returned an invalid event time');
  const wall = `${match[1]}-${match[2]}-${match[3]}T${match[4]}:${match[5]}:${match[6]}`;
  const offset = !match[7] || match[7] === 'Z' ? 'Z' : match[7].replace(/^([+-]\d{2}):?(\d{2})$/, '$1:$2');
  const parsed = DateTime.fromISO(`${wall}${offset}`, { setZone: true });
  if (!parsed.isValid || parsed.toFormat("yyyy-MM-dd'T'HH:mm:ss") !== wall) return invalid('Veøy returned an invalid event time');
  if (!match[7]) return { local_time: wall };
  return { time: parsed.setZone(VEOY_ZONE).toISO({ suppressMilliseconds: true })! };
}

/**
 * The events block's reply: the consignment's events, newest first, staged by their wording. An event's `Title` is
 * its wording; its `Content` is free text that can name people, so it stands in only for a missing title. The
 * delivery's `SignedBy` is who took the consignment. The signature, the package number and the map point stay out.
 */
export function parseVeoyEvents(payload: unknown, consignment: VeoyConsignment): CarrierResult {
  const data = dataOf(payload);
  const list = isRecord(data.OutEventList) ? data.OutEventList.List : undefined;
  if (!Array.isArray(list) || list.length > MAX_EVENTS) return invalid('Veøy returned an invalid list of events');

  const seen = new Set<string>();
  const scans: { event: CarrierEvent; key: string; index: number; signer: string }[] = [];
  for (const [index, row] of list.entries()) {
    if (!isRecord(row)) return invalid('Veøy returned an invalid event');
    const when = readClock(row.DateTimeOfEvent);
    const description = text(row.Title, 300) || text(row.Content, 300);
    if (!when || !description) continue;
    // An event of the consignment is listed once per package: the page's list shows it under each.
    const key = JSON.stringify([when, description]);
    if (seen.has(key)) continue;
    seen.add(key);
    const type = text(row.TypeOfEvent, 60);
    const typed = statusMap.stage(type || null, description);
    const worded = classifyWording(description, 'in_transit');
    scans.push({
      event: { ...when, description,
        ...(typed ? { stage: typed, stage_source: 'carrier_map' } : worded.source !== 'none' ? { stage: worded.stage, stage_source: worded.source } : {}) },
      // An instant sorts by its UTC wall clock, beside the wall clocks of events without a zone.
      key: when.time ? DateTime.fromISO(when.time).toUTC().toFormat("yyyy-MM-dd'T'HH:mm:ss") : when.local_time!,
      index,
      signer: text(row.SignedBy, 120),
    });
  }
  if (!scans.length) throw new NoHistoryError(PROVIDER, undefined, { reason: 'listed' });

  // Newest first; the reply's own order breaks ties.
  scans.sort((a, b) => (a.key < b.key ? 1 : a.key > b.key ? -1 : a.index - b.index));
  const events = scans.map(({ event }) => event);
  const latest = events[0]!;
  const lead = leadingScan(events, statusMap);
  // The freight order's status, which the page shows over the events, sets the stage; the events stand in without one.
  const stage = consignment.orderStage ?? (lead?.stage as Stage | undefined);
  const signer = stage === 'delivered' ? scans.find((scan) => scan.event.stage === 'delivered' && scan.signer)?.signer : '';
  return {
    status: stage ? languageStageStatus(stage) : 'unknown',
    ...(stage ? { current_stage: stage, current_stage_source: consignment.orderStage ? 'carrier_map' : String(lead!.stage_source) } : {}),
    last_status_text: latest.description!,
    last_update: latest.time ?? null,
    ...(latest.local_time ? { last_update_local: latest.local_time } : {}),
    expected_delivery: null,
    ...consignment.details,
    ...(signer ? { signed_by: signer } : {}),
    // No reply has shown the arrival day filled, so it is named and not read as the estimate.
    ...(stage === 'delivered' ? {} : unreadEstimates({ 'ConsignmentInfo.Consignment.ETA': consignment.eta })),
    events,
  };
}
