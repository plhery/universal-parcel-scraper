import { load } from '../../core/transport/html.js';
import { DateTime } from 'luxon';
import { normalizeTrackingNumber } from '../../core/detection/index.js';
import { IndeterminateError, InvalidInputError, NoHistoryError, NotFoundError, SchemaError } from '../../core/errors/index.js';
import type { CarrierEvent, CarrierResult } from '../../core/result/index.js';
import { collectByDay, lastMovement } from '../../core/result/pickup.js';
import { unreadEstimates } from '../../core/result/unread.js';
import { dayStands } from '../../core/result/window.js';
import { languageStageStatus, type Stage } from '../../core/status/index.js';
import { firstOccurrence } from '../../core/time/index.js';
import { clean } from '../../core/transport/index.js';
import { isRecord } from '../../core/types.js';
import { andreaniMilestoneStage, andreaniStage } from './status.js';

export const PROVIDER = 'Andreani';
// A long history is a few kilobytes, with the page's help texts around it.
export const ANDREANI_MAX_BYTES = 512 * 1024;
// Letters and digits with at least one digit. The tracker takes any text:
// Andreani's fifteen-digit numbers, its lettered ones and senders' references.
const NUMBER = /^(?=[A-Z]*\d)[A-Z0-9]{6,30}$/;
// A wall clock to the second, sometimes with a fraction.
const CLOCK = /^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2})(?:\.\d{1,7})?$/;
const ZONE = 'America/Argentina/Buenos_Aires';
// An identity-card number, should a recipient's ever reach the wording: named as one, or seven or eight digits alone.
const IDENTITY = /(?<=\b(?:DNI|documento|CUI[LT])\b\D{0,8})\d[\d.-]{5,}\d|(?<![\p{L}\d+.()-]|\d )(?:\d{7,8}|\d{1,2}(?:\.\d{3}){2})(?![\p{L}\d()-]|[. ]\d)/giu;
// The line of a parcel held at a branch: "Ya podés retirar tu envío en sucursal Ejemplo (calle 1). Tenés tiempo hasta el 01/01/2026."
const HELD_AT = /^ya podés retirar tu envío en (?:la )?sucursal (.+?)\.?(?: Tenés tiempo hasta el (\d{1,2}\/\d{1,2}\/\d{4})\.?)?$/iu;
// The reply's sentence for a parcel on its way: "Lo recibirás, a más tardar, el 28/12". Of two days, the last counts.
const PROMISED = /\brecibirás\b[^\d/]*(?:\d{1,2}\/\d{1,2} (?:y|al?) (?:el )?(?:\p{L}+ )?)?(\d{1,2})\/(\d{1,2})(?![\d/])/iu;
// The round's scan names its own day: "Hoy te visitaremos para entregarte tu envío."
const ROUND_TODAY = /^hoy te visitaremos\b/iu;
const ON_ITS_WAY: ReadonlySet<Stage> = new Set<Stage>(['registered', 'accepted', 'in_transit', 'out_for_delivery']);
const MAX_MILESTONES = 30;
const MAX_SCANS = 300;
const MAX_EVENTS = 100;

/** A number for Andreani's tracker, in capitals; anything else is not one it issues. */
export function normalizeAndreaniNumber(raw: string): string {
  const number = raw.length <= 64 ? normalizeTrackingNumber(raw).toUpperCase() : '';
  if (!NUMBER.test(number)) throw new InvalidInputError(PROVIDER, 'Andreani numbers are six to thirty letters and digits');
  return number;
}

/**
 * A scan's line as the page shows it: the HTML the service words it in, as
 * text. Identity-card numbers are dropped.
 */
export function andreaniWording(html: string): string {
  const text = load(html.replace(/<br\s*\/?>|<\/(?:p|div|li)>/gi, ' '), null, false).text();
  return clean(text.replace(IDENTITY, '').replace(/\s+([,;:.!?])/g, '$1'), 400);
}

/**
 * A scan's clock. The service sends Argentina's wall clock without an offset:
 * the delivery time it writes into its own summary sentence matches the
 * delivery scan's. Argentina has one zone, without daylight saving.
 */
function scanTime(value: unknown): string {
  const wall = typeof value === 'string' ? CLOCK.exec(value.trim())?.[1] : undefined;
  // UTC only checks the calendar fields. Luxon rolls 24:00 over to the next day.
  const checked = wall ? DateTime.fromISO(wall, { zone: 'UTC' }) : null;
  if (!wall || !checked?.isValid || checked.toFormat("yyyy-MM-dd'T'HH:mm:ss") !== wall) {
    throw new SchemaError(PROVIDER, 'Andreani returned an invalid scan time');
  }
  return firstOccurrence(DateTime.fromISO(wall, { zone: ZONE })).toISO({ suppressMilliseconds: true })!;
}

/** A missed visit, the wait at a branch, or the end of a parcel that was not delivered. */
const ENDS: ReadonlySet<string | undefined> = new Set<string | undefined>(['failed_attempt', 'ready_for_pickup', 'exception'] satisfies Stage[]);

/**
 * The day to expect: the last one the sentence promises, also once it has passed without a visit, or the round's own once
 * the newest scan says it is today's. The day of a missed visit, or of the wait at a branch, is over.
 */
function expectedDay(sentence: unknown, events: readonly CarrierEvent[], stage: Stage | undefined): string | null {
  const newest = events[0]!;
  if (!stage || !(ON_ITS_WAY.has(stage) || stage === 'failed_attempt')) return null;
  const promised = promisedDay(sentence, newest.time!);
  if (promised && stage === 'out_for_delivery' && ROUND_TODAY.test(newest.description!)) return newest.time!.slice(0, 10);
  return promised && dayStands(promised, events, ({ time }) => time, (event) => ENDS.has(event.stage)) ? promised : null;
}

/** A required text field; anything but a non-empty string is a changed reply. */
function required(row: Record<string, unknown>, key: string, maxLength = 200): string {
  const value = row[key];
  const text = typeof value === 'string' ? clean(value, maxLength) : '';
  if (!text) throw new SchemaError(PROVIDER, `Andreani returned a reply without its ${key}`);
  return text;
}

/** The branch a scan names, or '' without one. */
function branch(value: unknown): string {
  if (value === null || value === undefined) return '';
  if (!isRecord(value)) throw new SchemaError(PROVIDER, 'Andreani returned an invalid branch');
  const name = value.nombre;
  if (name === null || name === undefined) return '';
  if (typeof name !== 'string') throw new SchemaError(PROVIDER, 'Andreani returned an invalid branch');
  return clean(name, 120);
}

/** The branch that holds the parcel, or that it was collected from, with the street it gives in brackets, and until when it does: from the newest line that says so. */
function heldAt(events: readonly CarrierEvent[], stage: string | undefined): Pick<CarrierResult, 'pickup_point' | 'pickup_deadline'> {
  if (stage !== 'ready_for_pickup' && !(stage === 'delivered' && lastMovement(events) === 'ready_for_pickup')) return {};
  const held = events.map(({ description }) => HELD_AT.exec(description ?? '')).find(Boolean);
  return held ? { pickup_point: `Sucursal ${held[1]!}`, ...collectByDay(stage, held[2]) } : {};
}

/** The last day the reply's sentence promises, which names no year: the one nearest the newest scan. */
function promisedDay(sentence: unknown, newest: string): string | null {
  const [, day, month] = (typeof sentence === 'string' && PROMISED.exec(andreaniWording(sentence))) || [];
  if (!day || !month) return null;
  const scanned = newest.slice(0, 10);
  const nearest = [-1, 0, 1].map((years) => `${Number(scanned.slice(0, 4)) + years}-${month.padStart(2, '0')}-${day.padStart(2, '0')}`)
    .map((date) => ({ date, away: DateTime.fromISO(date, { zone: 'UTC' }).diff(DateTime.fromISO(scanned, { zone: 'UTC' }), 'days').days }))
    .filter(({ away }) => Number.isFinite(away))
    .sort((a, b) => Math.abs(a.away) - Math.abs(b.away))[0];
  return nearest?.date ?? null;
}

interface Scan {
  event: CarrierEvent;
  at: number;
}

/** One milestone: its heading and the lines the page lists under it. */
function readMilestone(row: unknown): Scan[] {
  if (!isRecord(row)) throw new SchemaError(PROVIDER, 'Andreani returned an invalid milestone');
  const heading = required(row, 'titulo', 120);
  const lines = row.traducciones ?? [];
  if (!Array.isArray(lines)) throw new SchemaError(PROVIDER, 'Andreani returned a milestone with invalid scans');
  return lines.map((line) => {
    if (!isRecord(line) || typeof line.traduccion !== 'string') throw new SchemaError(PROVIDER, 'Andreani returned an invalid scan');
    const description = andreaniWording(line.traduccion) || heading;
    const time = scanTime(line.fechaEvento);
    const location = branch(line.sucursal);
    const staged = andreaniStage(heading, description);
    const event: CarrierEvent = {
      time,
      ...(location ? { location } : {}),
      description,
      ...(staged ? { stage: staged.stage, stage_source: staged.source } : {}),
    };
    return { event, at: DateTime.fromISO(time).toMillis() };
  });
}

/**
 * The reply of the tracker's `/api/v3/Tracking` for one number: the parcel's
 * current milestone and every milestone with the lines the page lists under
 * it. A reply without a shipment is the page's "No se encontraron
 * resultados". A shipment must name the number asked.
 */
export function parseAndreani(payload: unknown, raw: string): CarrierResult {
  const number = normalizeAndreaniNumber(raw);
  if (payload === null) throw new NotFoundError(PROVIDER);
  if (!isRecord(payload)) throw new SchemaError(PROVIDER, 'Andreani returned an invalid reply');
  const echoed = required(payload, 'numeroAndreani', 64);
  if (normalizeTrackingNumber(echoed).toUpperCase() !== number) throw new IndeterminateError(PROVIDER, 'Andreani answered for another shipment');
  const milestones = payload.timelines ?? [];
  if (!Array.isArray(milestones) || milestones.length > MAX_MILESTONES) throw new SchemaError(PROVIDER, 'Andreani returned invalid milestones');
  const current = payload.procesoActual;
  if (current !== null && current !== undefined && !isRecord(current)) throw new SchemaError(PROVIDER, 'Andreani returned an invalid current state');

  const scans = milestones.flatMap(readMilestone);
  if (scans.length > MAX_SCANS) throw new SchemaError(PROVIDER, 'Andreani returned too many scans');
  const seen = new Set<string>();
  // Newest first, whatever order the milestones come in; equal clocks keep the reply's order.
  const ordered = scans.filter(({ event }) => {
    const identity = JSON.stringify([event.time, event.description]);
    if (seen.has(identity)) return false;
    seen.add(identity);
    return true;
  }).sort((a, b) => b.at - a.at);
  if (!ordered.length) throw new NoHistoryError(PROVIDER);

  const events = ordered.map(({ event }) => event);
  const newest = events[0]!;
  // The page heads the parcel with its current milestone. A milestone that
  // ends the journey decides; otherwise the newest scan, which can say more.
  const heading = isRecord(current) && typeof current.titulo === 'string' ? clean(current.titulo, 120) : '';
  const summary = heading ? andreaniMilestoneStage(heading) : undefined;
  const ending = summary === 'delivered' || summary === 'returned' || summary === 'exception';
  const stage = ((ending ? summary : newest.stage) ?? summary) as Stage | undefined;
  const source = stage && stage === newest.stage ? newest.stage_source : 'carrier_map';
  // The delivery is the first scan of the run of delivered scans the history ends with.
  const ended = events.findIndex((event) => event.stage && event.stage !== 'delivered');
  const delivery = stage === 'delivered'
    ? events.slice(0, ended < 0 ? undefined : ended).reverse().find((event) => event.stage === 'delivered') : undefined;
  const lastMile = isRecord(payload.ultimaMilla) ? payload.ultimaMilla : {};
  const address = typeof lastMile.domicilioDestino === 'string' ? clean(lastMile.domicilioDestino, 200) : '';
  const driver = typeof lastMile.nombreChofer === 'string' ? clean(lastMile.nombreChofer, 120) : '';
  const sender = typeof payload.nombreRemitente === 'string' ? clean(payload.nombreRemitente, 160) : '';
  // The service of the contract the parcel travels under; the rest of the merchant's account is not kept.
  const contract = isRecord(payload.cliente) && isRecord(payload.cliente.contrato) ? payload.cliente.contrato : {};
  const service = typeof contract.servicio === 'string' ? clean(contract.servicio, 80) : '';
  return {
    status: stage ? languageStageStatus(stage) : 'unknown',
    ...(stage ? { current_stage: stage, current_stage_source: source } : {}),
    last_status_text: newest.description!,
    last_update: newest.time!,
    expected_delivery: expectedDay(payload.fechaEstimadaDeEntrega, events, stage),
    ...(delivery ? { delivered_at: delivery.time! } : {}),
    ...(/\p{L}/u.test(sender) ? { sender_name: sender } : {}),
    ...(/\p{L}/u.test(address) ? { receiver_address: address } : {}),
    ...(/\p{L}/u.test(driver) ? { courier_name: driver } : {}),
    ...(/\p{L}/u.test(service) ? { service_name: service } : {}),
    // An estimate of the round itself, in a layout not known yet.
    ...(stage && ON_ITS_WAY.has(stage) ? unreadEstimates({ 'ultimaMilla.fechaEta': lastMile.fechaEta }) : {}),
    ...heldAt(events, stage),
    events: events.slice(0, MAX_EVENTS),
    ...(events.length > MAX_EVENTS ? { history_truncated: true } : {}),
  };
}
