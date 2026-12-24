/**
 * Southwest Airlines Cargo's public tracker at swacargo.com. Its page asks `cargoapi.swab2b.com/v1/shipments/<waybill>`
 * for the air waybill, which answers `{"message": "Air waybill not found"}` with HTTP 404 for a waybill it does not
 * hold, and else the waybill (`awbPrefix`, `awbNumber`), its status (`awbstatus`, or `awbStatus` on the details page),
 * its route (`origin.code`, `destination.code`), the dates of its steps (`bookingCompletionDate`, `awbCreateDate`,
 * `tenderedDate`, `manifestDate`) and its lots (`routeInformations`: `lotNumber`, `currentLotStatus`, `receivedDate`,
 * `deliveredDate`, the pieces and the flights), beside the shipper, the consignee and the cargo.
 *
 * The details page shows the waybill as five steps: Booked (when the booking was completed, or the waybill created when
 * the booking came after the tender), Tendered, Manifested, On Hand once every lot is received at the destination, and
 * Delivered once every lot is collected. The adapter gives the same steps as scans, at the origin's airport for the
 * first three and the destination's for the last two. A time is an ISO time, read with the offset it states, or
 * `MM/DD/YYYY hh:mm AM`, a wall clock.
 */
import { hasMod7CheckDigit } from '../../core/detection/numericChecksums.js';
import { ChallengeError, IndeterminateError, InvalidInputError, NoHistoryError, NotFoundError, SchemaError } from '../../core/errors/index.js';
import type { CarrierEvent, CarrierResult } from '../../core/result/index.js';
import { leadingScan } from '../../core/result/unstaged.js';
import { languageStageStatus, type Stage } from '../../core/status/index.js';
import { clean } from '../../core/transport/text.js';
import { isRecord } from '../../core/types.js';
import { southwestCodeStage, southwestCodeWording, southwestStepStage, statusMap } from './status.js';

export const PROVIDER = 'Southwest Airlines Cargo';
export const PREFIX = '526';
// A waybill's reply is a few kilobytes, with a row per lot and line.
export const SOUTHWEST_MAX_BYTES = 512 * 1024;
const MAX_LOTS = 200;
// 2026-11-02T10:41:00-06:00, an ISO time with or without seconds, fractions and an offset.
const ISO = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2}))?(?:\.\d+)?(Z|[+-]\d{2}:?\d{2})?$/;
// 11/02/2026 10:41 AM, the form the page reads a time without a T in, with a 12- or 24-hour clock.
const WRITTEN = /^(\d{2})\/(\d{2})\/(\d{4}) (\d{1,2}):(\d{2})(?::(\d{2}))?(?: ?([AP]M))?$/i;
const NOT_FOUND = /^air ?waybill not found\.?$/i;
const CHALLENGE = /_cf_chl_opt|cf-turnstile|<title>\s*Just a moment|captcha-delivery|awswaf|Request unsuccessful\. Incapsula/i;

const text = (value: unknown, max: number) => (typeof value === 'string' ? clean(value, max) : '');
const codeOf = (value: unknown) => text(value, 12).toUpperCase();

/** Southwest's prefix 526, then an eight-digit serial ending in the first seven digits' remainder by seven. */
export function normalizeSouthwestNumber(raw: string): string {
  // Waybills are written 526-12345675, 526 1234 5675 or without the prefix.
  const [, serial = ''] = /^(?:526)?(\d{8})$/.exec(typeof raw === 'string' && raw.length <= 40 ? raw.replace(/[\s-]/g, '') : '') ?? [];
  if (!serial || !hasMod7CheckDigit(serial)) {
    throw new InvalidInputError(PROVIDER, `Enter a ${PROVIDER} air waybill beginning with ${PREFIX}`);
  }
  return PREFIX + serial;
}

/** The waybill as the tracker's links write it, 526-12345675. */
export const formNumber = (number: string): string => `${number.slice(0, 3)}-${number.slice(3)}`;

function readJson(body: string): unknown {
  if (CHALLENGE.test(body.slice(0, 64_000))) throw new ChallengeError(PROVIDER, `${PROVIDER} answered with a browser check`);
  try {
    return JSON.parse(body);
  } catch {
    throw new SchemaError(PROVIDER, `${PROVIDER} returned a reply that is not JSON`);
  }
}

/** A date and time that exist, as numbers. */
function checked(year: number, month: number, day: number, hour: number, minute: number): boolean {
  const check = new Date(Date.UTC(year, month - 1, day, hour, minute));
  return check.getUTCFullYear() === year && check.getUTCMonth() === month - 1 && check.getUTCDate() === day
    && check.getUTCHours() === hour && check.getUTCMinutes() === minute;
}

const pad = (value: number) => String(value).padStart(2, '0');

/** A step's time: an instant when it states its offset, else a wall clock. */
function readClock(value: string): Pick<CarrierEvent, 'time' | 'local_time'> {
  const iso = ISO.exec(value);
  if (iso) {
    const [year, month, day, hour, minute] = iso.slice(1, 6).map(Number) as [number, number, number, number, number];
    if (!checked(year, month, day, hour, minute)) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid time`);
    const wall = `${iso[1]}-${iso[2]}-${iso[3]}T${iso[4]}:${iso[5]}:${iso[6] ?? '00'}`;
    if (!iso[7]) return { local_time: wall };
    const offset = iso[7] === 'Z' ? 'Z' : iso[7].replace(/^([+-]\d{2}):?(\d{2})$/u, '$1:$2');
    return { time: new Date(`${wall}${offset}`).toISOString() };
  }
  const written = WRITTEN.exec(value);
  if (!written) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid time`);
  const [month, day, year, clock, minute] = written.slice(1, 6).map(Number) as [number, number, number, number, number];
  const meridiem = written[7]?.toUpperCase();
  // The page reads the hour as 24-hour and lets PM move a morning hour: 04:48 PM and 16:48 PM are both 16:48.
  const hour = meridiem === 'PM' && clock < 12 ? clock + 12 : meridiem === 'AM' && clock === 12 ? 0 : clock;
  if ((meridiem === 'AM' && clock > 12) || !checked(year, month, day, hour, minute)) {
    throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid time`);
  }
  return { local_time: `${year}-${pad(month)}-${pad(day)}T${pad(hour)}:${pad(minute)}:${written[6] ?? '00'}` };
}

const sortKey = (event: Pick<CarrierEvent, 'time' | 'local_time'>) => (event.time ? Date.parse(event.time) : Date.parse(`${event.local_time!}Z`));

/** A step's time, or none while the reply leaves it empty. */
function stepClock(value: unknown): Pick<CarrierEvent, 'time' | 'local_time'> | null {
  if (value === null || value === undefined || value === '') return null;
  if (typeof value !== 'string') throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid time`);
  return readClock(value.trim());
}

/** The waybill a reply answers for, as the adapter numbers it: the prefix and the eight-digit serial. */
function waybillOf(reply: Record<string, unknown>): string {
  const part = (value: unknown, width: number) => (typeof value === 'number' && Number.isSafeInteger(value) && value >= 0
    ? String(value).padStart(width, '0') : typeof value === 'string' ? value.trim() : '');
  return `${part(reply.awbPrefix, 3)}${part(reply.awbNumber, 8)}`;
}

interface Lot {
  status: string;
  received: Pick<CarrierEvent, 'time' | 'local_time'> | null;
  collected: Pick<CarrierEvent, 'time' | 'local_time'> | null;
}

/** The latest of the lots' times once every lot has one, as the page completes its On Hand and Delivered steps. */
function everyLot(lots: readonly Lot[], pick: (lot: Lot) => Lot['received']): Pick<CarrierEvent, 'time' | 'local_time'> | null {
  const times = lots.map(pick);
  if (!times.length || times.some((time) => time === null)) return null;
  return times.reduce((latest, time) => (sortKey(time!) > sortKey(latest!) ? time : latest))!;
}

const KG_PER: Readonly<Record<string, number>> = { LB: 0.453_592_37, KG: 1 };
const SIDE_UNITS: Readonly<Record<string, string>> = { IN: 'in', CM: 'cm' };
const amount = (value: unknown) => (typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : 0);

/** The cargo lines' weight together, and the size of a waybill of one piece, in the units each line states. */
function measures(lines: unknown): Pick<CarrierResult, 'weight_kg' | 'dimensions_text'> {
  const rows = (Array.isArray(lines) ? lines as unknown[] : []).filter(isRecord);
  const weights = rows.map((row) => amount(row.actualWeight) * (KG_PER[codeOf(row.actualWeightUOM)] ?? 0));
  const weight = weights.length && weights.every((each) => each > 0) ? Math.round(weights.reduce((sum, each) => sum + each, 0) * 1000) / 1000 : 0;
  const [only] = rows;
  const sides = rows.length === 1 && only!.pieces === 1 ? [only!.length, only!.width, only!.height].map(amount) : [];
  const unit = SIDE_UNITS[codeOf(only?.dimensionUOM)];
  return { ...(weight ? { weight_kg: weight } : {}), ...(unit && sides.length && sides.every(Boolean) ? { dimensions_text: `${sides.join(' × ')} ${unit}` } : {}) };
}

/** The shipper, and the consignee with the street, then the town, state and postal code. */
function parties(reply: Record<string, unknown>): Pick<CarrierResult, 'sender_name' | 'receiver_name' | 'receiver_address'> {
  const sender = text(reply.shipperName, 160);
  const receiver = text(reply.consigneeName, 160);
  const to = isRecord(reply.consigneeAddress) ? reply.consigneeAddress : {};
  const region = clean(`${text(to.state, 40)} ${text(to.zipCode, 20)}`, 60);
  const street = [text(to.addressLine, 200), text(to.addressLine2, 200)].filter(Boolean).join(', ');
  const address = [street, [text(to.city, 80), region].filter(Boolean).join(', ')].filter(Boolean).join('\n');
  return { ...(sender ? { sender_name: sender } : {}), ...(receiver ? { receiver_name: receiver } : {}), ...(address ? { receiver_address: address } : {}) };
}

/**
 * The waybill's reply: its steps that happened, newest first, staged by the page's steps, and the current stage by
 * them unless the waybill's status or a lot's says it was delivered, cancelled, missing or lost. The shipper's
 * address, flights and the cargo's contents are left out.
 */
export function parseSouthwestShipment(body: string, raw: string): CarrierResult {
  const number = normalizeSouthwestNumber(raw);
  const reply = readJson(body);
  if (!isRecord(reply)) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid waybill`);
  if (reply.awbNumber === undefined && typeof reply.message === 'string') {
    if (NOT_FOUND.test(reply.message.trim())) throw new NotFoundError(PROVIDER);
    throw new IndeterminateError(PROVIDER, `${PROVIDER} answered without the waybill`);
  }
  const waybill = waybillOf(reply);
  if (!/^\d{11}$/.test(waybill)) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid waybill`);
  if (waybill !== number) throw new IndeterminateError(PROVIDER, `${PROVIDER} answered for another waybill`);

  const rows = reply.routeInformations ?? reply.routeInformation ?? [];
  if (!Array.isArray(rows) || rows.length > MAX_LOTS) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid list of lots`);
  const lots: Lot[] = rows.map((row) => {
    if (!isRecord(row)) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid lot`);
    return { status: codeOf(row.currentLotStatus), received: stepClock(row.receivedDate), collected: stepClock(row.deliveredDate) };
  });
  const origin = isRecord(reply.origin) ? codeOf(reply.origin.code) : '';
  const destination = isRecord(reply.destination) ? codeOf(reply.destination.code) : '';
  const booked = stepClock(reply.bookingCompletionDate);
  const tendered = stepClock(reply.tenderedDate);
  const steps: [string, Pick<CarrierEvent, 'time' | 'local_time'> | null, string][] = [
    ['Booked', booked && tendered && sortKey(booked) > sortKey(tendered) ? stepClock(reply.awbCreateDate) : booked, origin],
    ['Tendered', tendered, origin],
    ['Manifested', stepClock(reply.manifestDate), origin],
    ['On Hand', everyLot(lots, (lot) => lot.received), destination],
    ['Delivered', everyLot(lots, (lot) => lot.collected), destination],
  ];
  // Newest first: the page's steps follow the freight, so the later step comes first whatever clock each is written in.
  const newestFirst = steps.reverse().flatMap(([description, when, location]): CarrierEvent[] => (when
    ? [{ ...when, description, ...(location ? { location } : {}), stage: southwestStepStage(description)!, stage_source: 'carrier_map' }] : []));
  if (!newestFirst.length) throw new NoHistoryError(PROVIDER, undefined, { reason: 'listed' });
  const latest = newestFirst[0]!;
  const lead = leadingScan(newestFirst, statusMap);
  const summary = codeOf(reply.awbstatus ?? reply.awbStatus);
  const summaryStage = summary ? southwestCodeStage(summary) : undefined;
  const troubled = lots.find((lot) => southwestCodeStage(lot.status) === 'exception')?.status;
  let stage = lead?.stage as Stage | undefined;
  let wording = latest.description!;
  if (summaryStage === 'delivered' || summaryStage === 'exception') {
    stage = summaryStage;
    wording = southwestCodeWording(summary) ?? wording;
  } else if (troubled && stage !== 'delivered') {
    stage = 'exception';
    wording = southwestCodeWording(troubled) ?? wording;
  }
  // Who collected the freight, on the last lot that names someone.
  const collector = stage === 'delivered' ? rows.map((row) => text((row as Record<string, unknown>).deliveredToCustomer, 160)).filter((name) => /\p{L}{2}/u.test(name)).at(-1) : undefined;
  const service = isRecord(reply.serviceLevel) ? text(reply.serviceLevel.description, 80) : '';
  return {
    status: stage ? languageStageStatus(stage) : 'unknown',
    ...(stage ? { current_stage: stage, current_stage_source: 'carrier_map' as const } : {}),
    last_status_text: wording,
    last_update: latest.time ?? null,
    ...(latest.local_time ? { last_update_local: latest.local_time } : {}),
    expected_delivery: null,
    ...parties(reply),
    ...(collector ? { signed_by: collector } : {}),
    ...(service ? { service_name: service } : {}),
    ...measures(reply.lineInformations),
    events: newestFirst,
  };
}
