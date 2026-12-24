/**
 * Schöni Transport's tracker. The public application at my.schoeni.ch opens a transport order by its Track &
 * Trace ID and asks `api.schoeni.ch/api/v1/tracktrace/<id>`, which answers the order (`shipment`) and its route
 * for the map. The order gives its status (`status`), its history (`history`: `created`, `type`,
 * `shipmentStatus`, `description` and an author), its legs (`movements`: the `from` and `to` places and the
 * delivery attempts, each with a status and the desired, estimated and effective loading and unloading times)
 * and its unloading date. An ID the tracker does not hold gets HTTP 404 and a message that names it.
 *
 * The page shows the times as written: a time without an offset is a wall clock, and a leg's effective date
 * and time of day are one.
 */
import { ChallengeError, IndeterminateError, InvalidInputError, NoHistoryError, NotFoundError, SchemaError,
  TransportError } from '../../core/errors/index.js';
import type { CarrierEvent, CarrierResult } from '../../core/result/index.js';
import { leadingScan } from '../../core/result/unstaged.js';
import { windowEstimate } from '../../core/result/window.js';
import { classifyWording, languageStageStatus, type Stage } from '../../core/status/index.js';
import { countryCode } from '../../core/time/index.js';
import { clean } from '../../core/transport/text.js';
import { isRecord } from '../../core/types.js';
import { schoeniCodeStage, schoeniLabel, statusMap } from './status.js';

export const PROVIDER = 'Schöni Transport';
// An order's reply is tens of kilobytes at most.
export const SCHOENI_MAX_BYTES = 1024 * 1024;
const MAX_EVENTS = 300;
// Schöni publishes no layout for its Track & Trace ID: 4 to 64 letters, digits and hyphens, with a digit.
const NUMBER = /^(?=[A-Z-]*\d)[A-Z0-9-]{4,64}$/;
// "2026-03-12T07:45:00", seconds, fractions and an offset optional.
const CLOCK = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2})(\.\d+)?)?(Z|[+-]\d{2}:?\d{2})?$/;
// A leg's date, "2026-03-13" or a time on it, and its time of day, "10:15:00".
const DAY = /^(\d{4})-(\d{2})-(\d{2})(?:T[\d:.]+(?:Z|[+-]\d{2}:?\d{2})?)?$/;
const TIME_OF_DAY = /^(\d{2}):(\d{2})(?::\d{2}(?:\.\d+)?)?$/;
const CHALLENGE = /_cf_chl_opt|cf-turnstile|<title>\s*Just a moment|captcha-delivery|awswaf/i;
// The status a delivery attempt has once carried out, as the page's movement timeline reads it.
const EXECUTED = 'Executed', FAILED = 'NotExecuted';
// Order states that close the order: they set its stage whatever its scans say.
const FINAL_STAGES: ReadonlySet<Stage> = new Set(['delivered', 'exception']);

const squeeze = (value: string) => value.toUpperCase().replace(/\s+/gu, '');
const text = (value: unknown, max: number) => (typeof value === 'string' ? clean(value, max) : '');

/** A Schöni Track & Trace ID, upper case and without spaces. */
export function normalizeSchoeniNumber(raw: string): string {
  const number = typeof raw === 'string' && raw.length <= 80 ? squeeze(raw) : '';
  if (!NUMBER.test(number)) throw new InvalidInputError(PROVIDER, `${PROVIDER} Track & Trace IDs are 4 to 64 letters, digits and hyphens`);
  return number;
}

function json(body: string): unknown {
  try {
    return JSON.parse(body);
  } catch {
    throw new SchemaError(PROVIDER, `${PROVIDER} returned a reply that is not JSON`);
  }
}

/** A real date, checked. */
function realDay(year: number, month: number, day: number): boolean {
  const check = new Date(Date.UTC(year, month - 1, day));
  return check.getUTCMonth() === month - 1 && check.getUTCDate() === day;
}

interface Clock {
  at: Pick<CarrierEvent, 'time' | 'local_time'>;
  /** The time as written, without its offset: the order of scans written with and without one. */
  written: string;
}

/** A history entry's time: an instant when it states its offset, else a wall clock. */
function historyClock(value: unknown): Clock {
  const match = CLOCK.exec(text(value, 48));
  const [year, month, day, hour, minute] = (match?.slice(1, 6) ?? []).map(Number) as [number, number, number, number, number];
  if (!match || !realDay(year, month, day) || hour > 23 || minute > 59) {
    throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid history time`);
  }
  const written = `${match[1]}-${match[2]}-${match[3]}T${match[4]}:${match[5]}:${match[6] ?? '00'}`;
  if (!match[8]) return { at: { local_time: written }, written };
  const offset = match[8] === 'Z' ? 'Z' : match[8].replace(/^([+-]\d{2}):?(\d{2})$/, '$1:$2');
  return { at: { time: new Date(`${written}${(match[7] ?? '').slice(0, 4)}${offset}`).toISOString() }, written };
}

/** A leg's day, as written. */
function legDay(value: unknown): string | null {
  if (value === null || value === undefined) return null;
  const match = DAY.exec(text(value, 48));
  if (!match || !realDay(Number(match[1]), Number(match[2]), Number(match[3]))) {
    throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid leg date`);
  }
  return `${match[1]}-${match[2]}-${match[3]}`;
}

/** A leg's time of day, "HH:mm", as the page cuts it. */
function legTime(value: unknown): string | null {
  if (value === null || value === undefined || value === '') return null;
  const match = TIME_OF_DAY.exec(text(value, 24));
  if (!match || Number(match[1]) > 23 || Number(match[2]) > 59) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid leg time`);
  return `${match[1]}:${match[2]}`;
}

/** A leg's place: its town and country, without the name, street or postcode. */
function place(value: unknown): string {
  if (!isRecord(value)) return '';
  return [text(value.city, 80), text(value.country, 8)].filter(Boolean).join(', ');
}

interface Scan { event: CarrierEvent; written: string }

/** The order's history: its status changes and notes, with the page's label where an entry gives a status alone. */
function historyScans(history: unknown): Scan[] {
  if (history === null || history === undefined) return [];
  if (!Array.isArray(history) || history.length > MAX_EVENTS) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid history`);
  return history.flatMap((entry): Scan[] => {
    if (!isRecord(entry)) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid history entry`);
    const code = entry.type === 'ShipmentStatus' ? text(entry.shipmentStatus, 40) : '';
    const description = text(entry.description, 300) || (code ? schoeniLabel(code) ?? '' : '');
    if (!description) return [];
    const { at, written } = historyClock(entry.created);
    // A status entry is staged by its code alone; a note by Schöni's wording, else the shared rules.
    const mapped = code ? schoeniCodeStage(code) : statusMap.stage(null, description);
    const worded = code || mapped ? null : classifyWording(description, 'in_transit');
    const staged = mapped ? { stage: mapped, stage_source: 'carrier_map' }
      : worded && worded.source !== 'none' ? { stage: worded.stage, stage_source: worded.source } : {};
    return [{ event: { ...at, description, ...(code ? { provider_code: code } : {}), ...staged }, written }];
  });
}

/**
 * The legs' effective loading and unloading times, at the leg's places. The last leg's unloading is the
 * delivery; an earlier leg's unloading and every loading keep the order in transit.
 */
function legScans(movements: unknown): { scans: Scan[]; estimate: string | null } {
  if (movements === null || movements === undefined) return { scans: [], estimate: null };
  if (!Array.isArray(movements) || movements.length > MAX_EVENTS) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid list of legs`);
  const scans: Scan[] = [];
  let estimate: string | null = null;
  movements.forEach((movement, index) => {
    if (!isRecord(movement)) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid leg`);
    const attempts = movement.deliveryAttempts ?? [];
    if (!Array.isArray(attempts) || attempts.length > MAX_EVENTS) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid list of attempts`);
    const last = index === movements.length - 1;
    attempts.forEach((attempt, tried) => {
      if (!isRecord(attempt)) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid attempt`);
      for (const [side, description, where] of [['loading', 'Laden', movement.from], ['unloading', 'Entladen', movement.to]] as const) {
        const stop = attempt[side];
        if (stop === null || stop === undefined) continue;
        if (!isRecord(stop)) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid leg stop`);
        const day = legDay(stop.effectiveDate);
        const time = legTime(stop.effectiveFrom);
        // The newest attempt of the last leg, which the page lists first, while it is not unloaded: the page's expected unloading day.
        if (last && side === 'unloading' && tried === 0 && !day && attempt.status !== FAILED) estimate = legDay(stop.estimatedDate);
        if (!day || !time) continue;
        const delivered = last && side === 'unloading' && attempt.status === EXECUTED;
        const location = place(where);
        const written = `${day}T${time}:00`;
        scans.push({ event: { local_time: written, description, ...(location ? { location } : {}),
          stage: delivered ? 'delivered' : 'in_transit', stage_source: 'carrier_map' }, written });
      }
    });
  });
  return { scans, estimate };
}

/** The order's unloading date, with its specific time window when it has one. */
function unloadingDate(unloading: unknown): string | null {
  if (!isRecord(unloading)) return null;
  const day = legDay(unloading.date);
  if (!day) return null;
  const [from, to] = [legTime(unloading.specificTimeFrom), legTime(unloading.specificTimeTo)];
  return windowEstimate(from ? `${day} ${from}` : day, to ? `${day} ${to}` : day).expected_delivery;
}

/** The sender, the recipient with the address and the country of the unloading, and the goods' weight, as the page shows them. */
function details(shipment: Record<string, unknown>): Partial<CarrierResult> {
  const recipient = isRecord(shipment.recipient) ? shipment.recipient : {};
  const stop = isRecord(shipment.unloading) && text(shipment.unloading.city, 80) ? shipment.unloading : recipient;
  const sender = isRecord(shipment.sender) ? text(shipment.sender.name, 120) : '';
  const receiver = text(recipient.name, 120);
  const address = [text(stop.street, 160), [text(stop.postalCode, 16), text(stop.city, 80)].filter(Boolean).join(' ')].filter(Boolean).join('\n');
  const country = countryCode(text(stop.country, 8));
  const goods: unknown[] = Array.isArray(shipment.goods) ? shipment.goods : [];
  // The page labels each line's weight "Total Gewicht … kg".
  const weights = goods.map((good) => (isRecord(good) && typeof good.weight === 'number' && good.weight > 0 ? good.weight : null));
  const weight = weights.length && weights.every((value) => value !== null) ? weights.reduce((sum, value) => sum + value, 0) : 0;
  // It shows a line's size as "Dimension … x … x … cm", that of each piece.
  const good = goods.length === 1 && isRecord(goods[0]) && goods[0].amount === 1 ? goods[0] : {};
  const sides = [good.length, good.width, good.height];
  return {
    ...(sender ? { sender_name: sender } : {}),
    ...(receiver ? { receiver_name: receiver } : {}),
    ...(address ? { receiver_address: address } : {}),
    ...(country ? { destination_country: country } : {}),
    ...(weight ? { weight_kg: Math.round(weight * 1000) / 1000 } : {}),
    ...(sides.every((side) => typeof side === 'number' && side > 0) ? { dimensions_text: `${sides.join(' × ')} cm` } : {}),
  };
}

/** The reply the API sends for an ID it does not hold: HTTP 404 and a message that names the ID. */
export function parseSchoeniMissing(body: string, raw: string): never {
  const number = normalizeSchoeniNumber(raw);
  let reply: unknown = null;
  try {
    reply = JSON.parse(body);
  } catch {
    // A 404 page instead of the API's message is a moved service.
  }
  const message = isRecord(reply) ? text(reply.message, 200) : '';
  const named = /^TransportFile with Track & Trace ID (.+) not found$/i.exec(message)?.[1];
  if (named === undefined) throw new TransportError(PROVIDER, `${PROVIDER} tracker is unavailable`, { status: 404 });
  // The ID as the API writes it back, its hyphens aside: the tracker's numbers reach adapters without them.
  if (squeeze(named).replaceAll('-', '') !== number.replaceAll('-', '')) throw new IndeterminateError(PROVIDER, `${PROVIDER} answered for another ID`);
  throw new NotFoundError(PROVIDER);
}

/**
 * The order for one ID: its history and its legs' effective times newest first, its stage by its status code
 * when that closes the order, else by its newest scan, and its expected unloading day until it is delivered or cancelled.
 */
export function parseSchoeniReply(body: string, raw: string): CarrierResult {
  normalizeSchoeniNumber(raw);
  if (CHALLENGE.test(body.slice(0, 64_000))) throw new ChallengeError(PROVIDER, `${PROVIDER} answered with a browser check`);
  const reply = json(body);
  if (!isRecord(reply)) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid reply`);
  // The page shows "Auftrag konnte nicht gefunden werden" for a reply without an order too; the API says so with 404.
  if (reply.shipment === null || reply.shipment === undefined) throw new IndeterminateError(PROVIDER, `${PROVIDER} answered without the order`);
  const shipment = reply.shipment;
  if (!isRecord(shipment)) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid order`);
  // The route only draws the map.
  const legs = legScans(shipment.movements);
  const seen = new Set<string>();
  const scans = [...historyScans(shipment.history), ...legs.scans].filter(({ event }) => {
    const key = JSON.stringify([event.time ?? event.local_time, event.description, event.location]);
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
  if (!scans.length) throw new NoHistoryError(PROVIDER, undefined, { reason: 'listed' });

  // Newest first by the time as written; scans written alike keep the reply's order.
  scans.sort((a, b) => (a.written < b.written ? 1 : a.written > b.written ? -1 : 0));
  const events = scans.map(({ event }) => event);
  const latest = events[0]!;
  const code = text(shipment.status, 40);
  const coded = code ? schoeniCodeStage(code) : undefined;
  const lead = leadingScan(events, statusMap);
  const stage = coded && FINAL_STAGES.has(coded) ? coded : (lead?.stage as Stage | undefined) ?? coded;
  const source = stage === coded && coded ? 'carrier_map' : lead?.stage_source ?? 'carrier_map';
  const estimate = stage === 'delivered' || code === 'Cancelled' ? null : legs.estimate ?? unloadingDate(shipment.unloading);
  return {
    status: stage ? languageStageStatus(stage) : 'unknown',
    ...(stage ? { current_stage: stage, current_stage_source: source } : {}),
    ...(code ? { provider_code: code } : {}),
    last_status_text: latest.description!,
    last_update: latest.time ?? null,
    ...(latest.local_time ? { last_update_local: latest.local_time } : {}),
    expected_delivery: estimate,
    ...details(shipment),
    events,
  };
}
