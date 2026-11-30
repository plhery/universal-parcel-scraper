import { DateTime } from 'luxon';
import { normalizeTrackingNumber } from '../../core/detection/index.js';
import { ChallengeError, IndeterminateError, NoHistoryError, NotFoundError, SchemaError } from '../../core/errors/index.js';
import type { CarrierEvent, CarrierResult } from '../../core/result/index.js';
import { languageStageStatus, type Stage } from '../../core/status/index.js';
import { furtherAlong } from '../../core/status/progress.js';
import { clean } from '../../core/transport/index.js';
import { isRecord } from '../../core/types.js';
import { normalizeOrianNumber } from './number.js';
import { orianStage } from './status.js';

export { normalizeOrianNumber, orianSearchKey } from './number.js';

export const CARRIER = 'orian';
export const PROVIDER = 'Orian';
// A search reply is a few kilobytes per shipment, a shipment's details under twenty.
export const ORIAN_MAX_BYTES = 512 * 1024;

// The key the search gives each shipment, which opens its details.
const SECURITY_KEY = /^[0-9a-f]{32}$/i;
// A wall clock to the minute or second, sometimes with a fraction; the replies give no zone.
const CLOCK = /^(\d{4}-\d{2}-\d{2})T(\d{2}:\d{2})(:\d{2})?(?:\.\d{1,7})?(Z|[+-]\d{2}:?\d{2})?$/;
const COUNTRY = /^[A-Z]{2}$/;
// Firewall and bot check pages, which could stand in for a reply.
const CHALLENGE = /_cf_chl_opt|cf-turnstile|\/cdn-cgi\/challenge-platform\/|_Incapsula_Resource|captcha|requested URL was rejected|<title>\s*(?:Just a moment|Attention Required|Access Denied|Request Rejected|403 Forbidden)/i;
const MAX_SHIPMENTS = 100;
const MAX_ROWS = 300;
const MAX_EVENTS = 100;

function parseJson(body: string, what: string): Record<string, unknown> {
  let data: unknown;
  try {
    data = JSON.parse(body);
  } catch (cause) {
    if (CHALLENGE.test(body.slice(0, 64_000))) throw new ChallengeError(PROVIDER, 'Orian answered with a block page');
    throw new SchemaError(PROVIDER, `Orian returned a ${what} that is not JSON`, { cause });
  }
  if (!isRecord(data)) throw new SchemaError(PROVIDER, `Orian returned an invalid ${what}`);
  return data;
}

/** A text field, empty for null. */
function text(record: Record<string, unknown>, name: string, maxLength = 200): string {
  const value = record[name];
  if (value === null || value === undefined) return '';
  if (typeof value !== 'string') throw new SchemaError(PROVIDER, `Orian returned an invalid ${name}`);
  return clean(value, maxLength);
}

function flag(record: Record<string, unknown>, name: string): boolean {
  const value = record[name];
  if (value === null || value === undefined) return false;
  if (typeof value !== 'boolean') throw new SchemaError(PROVIDER, `Orian returned an invalid ${name}`);
  return value;
}

function list(record: Record<string, unknown>, name: string): unknown[] {
  const value = record[name];
  if (value === null || value === undefined) return [];
  if (!Array.isArray(value) || value.length > MAX_ROWS) throw new SchemaError(PROVIDER, `Orian returned an invalid ${name} list`);
  return value;
}

/** Whether a shipment carries the house number among its references, whole. */
function references(shipment: Record<string, unknown>, number: string): boolean {
  return ['House', 'CustomerReference'].some((name) => normalizeTrackingNumber(text(shipment, name, 64)) === number);
}

interface Clock { wall: string; time?: string; local_time?: string }

/**
 * A clock as the replies give it: Orian's wall clock, kept as such, or an
 * instant when the value states its offset.
 */
function clockOf(record: Record<string, unknown>, name: string): Clock | null {
  const raw = text(record, name, 40);
  if (!raw) return null;
  const match = CLOCK.exec(raw);
  const wall = match ? `${match[1]}T${match[2]}${match[3] ?? ':00'}` : '';
  // Read in UTC to check the calendar only; Luxon rolls 24:00 over, so only a clock that reads back unchanged is kept.
  const parsed = DateTime.fromISO(wall, { zone: 'UTC' });
  if (!match || !parsed.isValid || parsed.toFormat("yyyy-MM-dd'T'HH:mm:ss") !== wall) {
    throw new SchemaError(PROVIDER, `Orian returned an invalid ${name}`);
  }
  if (!match[4]) return { wall, local_time: wall };
  const instant = DateTime.fromISO(`${wall}${match[4]}`, { setZone: true });
  if (!instant.isValid) throw new SchemaError(PROVIDER, `Orian returned an invalid ${name}`);
  return { wall, time: instant.toISO({ suppressMilliseconds: true }) };
}

const clockFields = ({ time, local_time }: Clock): Pick<CarrierEvent, 'time' | 'local_time'> => (time ? { time } : { local_time: local_time! });

/**
 * The reply of `GetShipments` for a house number: the shipments the search
 * lists, by house and customer references together. Returns the key of the
 * one shipment that carries the whole number. An empty list without a CAPTCHA
 * is the tracker's not found; a CAPTCHA is a challenge; only other shipments,
 * or several, prove nothing.
 */
export function parseOrianSearch(body: string, raw: string): string {
  const number = normalizeOrianNumber(raw);
  const reply = parseJson(body, 'search reply');
  if (flag(reply, 'CaptchaRequired') || flag(reply, 'InvalidCaptcha')) throw new ChallengeError(PROVIDER, 'Orian asked for its image CAPTCHA');
  if (typeof reply.CaptchaRequired !== 'boolean' || !Array.isArray(reply.Shipments)) {
    throw new SchemaError(PROVIDER, 'Orian returned a search reply without its shipments');
  }
  const shipments = reply.Shipments;
  if (!shipments.length) throw new NotFoundError(PROVIDER);
  if (shipments.length > MAX_SHIPMENTS) throw new SchemaError(PROVIDER, 'Orian returned an oversized search reply');
  const keys = new Set<string>();
  for (const shipment of shipments) {
    if (!isRecord(shipment)) throw new SchemaError(PROVIDER, 'Orian returned an invalid shipment');
    if (!references(shipment, number)) continue;
    const key = text(shipment, 'SecurityKey', 64);
    if (!SECURITY_KEY.test(key)) throw new SchemaError(PROVIDER, 'Orian listed the shipment without a valid key');
    keys.add(key.toLowerCase());
  }
  if (!keys.size) throw new IndeterminateError(PROVIDER, 'Orian listed only other shipments for the reference');
  if (keys.size > 1) throw new IndeterminateError(PROVIDER, 'Orian listed several shipments under the reference');
  return [...keys][0]!;
}

interface Milestone { code: string; name: string; weight: number; done: boolean; estimation: boolean; date: Clock | null; estimate: Clock | null; staged: ReturnType<typeof orianStage> }

function milestoneOf(row: unknown): Milestone | null {
  if (!isRecord(row)) throw new SchemaError(PROVIDER, 'Orian returned an invalid milestone');
  if (flag(row, 'InActive')) return null;
  const code = typeof row.Code === 'number' ? String(row.Code) : text(row, 'Code', 40);
  const local = text(row, 'LocalName', 120);
  const name = text(row, 'Name', 120) || local;
  if (!name) throw new SchemaError(PROVIDER, 'Orian returned a milestone without its name');
  // The milestone's place in the list; its id, which has matched it, stands in.
  const weight = [row.Weight, row.Id].find((value): value is number => typeof value === 'number' && Number.isFinite(value));
  if (weight === undefined) throw new SchemaError(PROVIDER, 'Orian returned a milestone without its order');
  return { code, name, weight, done: flag(row, 'Done'), estimation: flag(row, 'IsEstimation'), date: clockOf(row, 'Date'),
    estimate: clockOf(row, 'EstimationDate'), staged: orianStage(null, name, local) };
}

interface Scan { wall: string; event: CarrierEvent }

function scanOf(clock: Clock, description: string, code: string, staged: ReturnType<typeof orianStage>): Scan {
  return { wall: clock.wall, event: {
    ...clockFields(clock), description, ...(code ? { provider_code: code } : {}),
    ...(staged ? { stage: staged.stage, stage_source: staged.source } : {}),
  } };
}

/** An event of the list beside the milestones: its name and type; its notes are not read. */
function eventOf(row: unknown): Scan | null {
  if (!isRecord(row)) throw new SchemaError(PROVIDER, 'Orian returned an invalid event');
  const description = text(row, 'LocalName', 300);
  const clock = clockOf(row, 'EventDatetime');
  if (!description || !clock) return null;
  const code = text(row, 'EventTypeId', 40);
  return scanOf(clock, description, code, orianStage(code || null, description));
}

const day = (clock: Clock | null): string | null => (clock ? (clock.time ?? clock.local_time!).slice(0, 10) : null);

function weightKg(shipment: Record<string, unknown>): number | null {
  const unit = text(shipment, 'GrossWeightUnitCode', 8).toUpperCase();
  const value = shipment.GrossWeight;
  if ((unit && unit !== 'KG') || typeof value !== 'number' || !Number.isFinite(value) || value <= 0 || value > 100_000) return null;
  return Math.round(value * 1000) / 1000;
}

/**
 * The reply of `GetShipment` for the key the search gave: the shipment's
 * milestones, the events listed beside them and the shipment itself. Done
 * milestones with a date and the events become the scans, on Orian's wall
 * clocks; the highest milestone done is the current status. The shipment
 * gives the weight, the destination country and the delivery estimate.
 * Names, addresses, the locker and the notes are not read.
 */
export function parseOrianShipment(body: string, raw: string): CarrierResult {
  const number = normalizeOrianNumber(raw);
  const reply = parseJson(body, 'shipment reply');
  const shipment = reply.ShipmentList;
  if (shipment === null) throw new IndeterminateError(PROVIDER, 'Orian did not open the shipment its search listed');
  if (!isRecord(shipment)) throw new SchemaError(PROVIDER, 'Orian returned a reply without its shipment');
  if (!references(shipment, number)) throw new IndeterminateError(PROVIDER, 'Orian answered for another shipment');

  const milestones = list(reply, 'Milestones').map(milestoneOf).filter((milestone): milestone is Milestone => milestone !== null);
  const done = milestones.filter((milestone) => milestone.done);
  const current = done.reduce<Milestone | undefined>((best, milestone) => (!best || milestone.weight > best.weight ? milestone : best), undefined);

  // The milestones from the highest, then the events in the order served, newest first; one wording at one clock once.
  const rows = [
    ...[...done].sort((left, right) => right.weight - left.weight)
      .flatMap((milestone) => (milestone.date ? [scanOf(milestone.date, milestone.name, milestone.code, milestone.staged)] : [])),
    ...list(reply, 'Events').map(eventOf).filter((scan): scan is Scan => scan !== null),
  ];
  const seen = new Set<string>();
  const scans = rows.filter(({ wall, event }) => {
    const key = JSON.stringify([wall, event.description]);
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  }).sort((left, right) => right.wall.localeCompare(left.wall));
  const events = scans.map(({ event }) => event);
  if (!current && !events.length) throw new NoHistoryError(PROVIDER, 'Orian lists the shipment without a status', { reason: 'listed' });

  const newest = events[0];
  // The newest staged event names the status when there is no milestone done or when it is further
  // along than the highest one: an early customs release comes before the arrival milestone.
  const staged = events.find((event) => event.stage);
  const ahead = staged && (!current || furtherAlong(current.staged?.stage, staged.stage)) ? staged : undefined;
  const stage = (ahead ? ahead.stage : current?.staged?.stage) as Stage | undefined;
  const stageSource = ahead ? ahead.stage_source : current?.staged?.source;
  const delivered = stage === 'delivered';
  const deliveredAt = delivered && current?.date?.time ? current.date.time : undefined;

  // The shipment's delivery estimate, else the delivery milestone's, until the parcel is delivered.
  const deliveryEstimate = milestones.find((milestone) => !milestone.done && milestone.estimation && milestone.staged?.stage === 'delivered');
  const expected = delivered ? null : day(clockOf(shipment, 'DeliveredEstimationDate')) ?? day(deliveryEstimate?.estimate ?? null);
  const country = text(shipment, 'ToPortCountryCode', 4).toUpperCase();
  const weight = weightKg(shipment);

  return {
    status: stage ? languageStageStatus(stage) : 'unknown',
    ...(stage ? { current_stage: stage, current_stage_source: stageSource! } : {}),
    last_status_text: ahead?.description ?? current?.name ?? newest!.description!,
    ...(ahead?.provider_code ? { provider_code: ahead.provider_code } : !ahead && current?.code ? { provider_code: current.code } : {}),
    last_update: newest?.time ?? null,
    ...(newest && !newest.time ? { last_update_local: newest.local_time } : {}),
    expected_delivery: expected,
    ...(deliveredAt ? { delivered_at: deliveredAt } : {}),
    ...(weight ? { weight_kg: weight } : {}),
    ...(COUNTRY.test(country) ? { destination_country: country } : {}),
    ...(events.length ? {} : { summary_only: true }),
    events: events.slice(0, MAX_EVENTS),
    ...(events.length > MAX_EVENTS ? { history_truncated: true } : {}),
  };
}
