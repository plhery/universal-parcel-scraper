import { IndeterminateError, InvalidInputError, NotFoundError, SchemaError } from '../../core/errors/index.js';
import type { CarrierEvent, CarrierResult } from '../../core/result/index.js';
import { languageStageStatus, type Stage } from '../../core/status/index.js';
import { calendarDay } from '../../core/time/index.js';
import { isRecord } from '../../core/types.js';
import { jetCargoStage, MILESTONES, NOT_DELIVERED } from './status.js';

export const PROVIDER = 'Jet Cargo Service';
// One order is a few hundred bytes.
export const JET_CARGO_MAX_BYTES = 256 * 1024;

// No order number has been seen. The page sends what is typed into its box as it stands, so the
// adapter keeps hyphens: an order is asked under the whole reference, never a shortened one.
const NUMBER = /^(?=[A-Z-]*\d)[A-Z0-9][A-Z0-9-]{2,28}[A-Z0-9]$/;
// The API's own words for an order it does not hold.
const ABSENT = /^La orden no existe\.?$/i;
// "2026-09-08 16:20:00", as the PHP service writes a MySQL date; or the Peruvian "08/09/2026 16:20".
const ISO = /^(\d{4})-(\d{2})-(\d{2})(?:[ T]([01]\d|2[0-3]):([0-5]\d)(?::([0-5]\d))?)?$/;
const DMY = /^(\d{2})[/-](\d{2})[/-](\d{4})(?: ([01]?\d|2[0-3]):([0-5]\d)(?::([0-5]\d))?)?$/;
// MySQL's zero date: a step the order has not reached.
const UNSET = /^0000-00-00/;
const MAX_REASONS = 100;

/** An order number on Jet Cargo Service's tracker, without surrounding or inner spaces. */
export function normalizeJetCargoNumber(raw: string): string {
  const number = typeof raw === 'string' && raw.length <= 64 ? raw.replace(/\s+/g, '').toUpperCase() : '';
  if (!NUMBER.test(number)) throw new InvalidInputError(PROVIDER, 'Jet Cargo Service order numbers are 4 to 30 letters and digits');
  return number;
}

const invalid = (message: string): never => { throw new SchemaError(PROVIDER, message); };
const text = (value: unknown, max = 120): string => (typeof value === 'string' || typeof value === 'number'
  ? String(value).replace(/\s+/g, ' ').trim().slice(0, max) : '');

/** A date the service gives as a wall clock in Peru, without an offset; none for an empty or zero date. */
export function jetCargoClock(value: unknown): string | undefined {
  if (value === null || value === undefined) return undefined;
  const raw = text(value, 40);
  if (!raw || UNSET.test(raw)) return undefined;
  const iso = ISO.exec(raw);
  const dmy = iso ? null : DMY.exec(raw);
  const [year, month, day, hour, minute, second] = iso
    ? [iso[1], iso[2], iso[3], iso[4], iso[5], iso[6]]
    : dmy ? [dmy[3], dmy[2], dmy[1], dmy[4], dmy[5], dmy[6]] : [];
  const date = year ? calendarDay(Number(year), Number(month), Number(day)) : null;
  if (!date || Number(year) < 2001) return invalid('Jet Cargo Service returned an unreadable date');
  return hour ? `${date}T${hour.padStart(2, '0')}:${minute}:${second ?? '00'}` : date;
}

const flagged = (value: unknown) => value === '1' || value === 1 || value === true;

/**
 * Reads the service's answer for one order. `{"error":true,"mensaje":"La orden no existe"}` is its
 * only not-found; the order is read only when it is the whole number asked. The receiver's identity
 * number and the photos stay behind.
 */
export function parseJetCargo(payload: unknown, number: string): CarrierResult {
  if (!isRecord(payload)) return invalid('Jet Cargo Service returned an unreadable reply');
  if (payload.error !== undefined && payload.error !== false) {
    if (payload.error === true && ABSENT.test(text(payload.mensaje))) throw new NotFoundError(PROVIDER, 'Jet Cargo Service has no order under this number');
    throw new IndeterminateError(PROVIDER, 'Jet Cargo Service answered with an error');
  }
  if (!Array.isArray(payload.ordenes)) return invalid('Jet Cargo Service returned a reply without its orders');
  const order: unknown = (payload.ordenes as unknown[]).find((entry) => isRecord(entry) && text(entry.idordenservicio, 64).replace(/\s+/g, '').toUpperCase() === number);
  // An empty list is not the service's not-found, and another order is not the one asked.
  if (!isRecord(order)) throw new IndeterminateError(PROVIDER, 'Jet Cargo Service did not answer for this order');

  const estado = text(order.estadooperacion, 60);
  const delivered = jetCargoStage(estado) === 'delivered';
  const origin = text(order.nombreorigen, 80);
  const destination = text(order.nombredestino, 80);
  // The page lights each step after the first by its flag, and every step of a delivered order.
  const reached = [true, flagged(order.swd), flagged(order.swdd), flagged(order.swe)].map((flag) => delivered || flag);
  const steps = MILESTONES.map((milestone, index) => ({ milestone, reached: reached[index]!, clock: jetCargoClock(order[milestone.field]) }));

  const events: (CarrierEvent & { local_time: string })[] = [];
  for (const { milestone, reached: done, clock } of steps) {
    if (!done || !clock) continue;
    const location = milestone.at === 'origin' ? origin : destination;
    events.push({ local_time: clock, description: milestone.wording, stage: milestone.stage, stage_source: 'carrier_map',
      ...(location ? { location } : {}) });
  }
  const reasons = Array.isArray(payload.motivos) ? payload.motivos : [];
  if (reasons.length > MAX_REASONS) return invalid('Jet Cargo Service returned too many reasons');
  for (const reason of reasons) {
    if (!isRecord(reason)) return invalid('Jet Cargo Service returned an unreadable reason');
    const wording = text(reason.motivo, 200);
    const clock = jetCargoClock(reason.fecha);
    if (!wording || !clock) continue;
    // The tracker lists the reasons under its heading; the reason alone would not say the delivery failed.
    events.push({ local_time: clock, description: `${NOT_DELIVERED}: ${wording}`, stage: jetCargoStage(NOT_DELIVERED),
      stage_source: 'carrier_map', ...(destination ? { location: destination } : {}) });
  }
  const ordered = events.map((event, index) => ({ event, index }))
    .sort((a, b) => b.event.local_time.localeCompare(a.event.local_time) || b.index - a.index).map(({ event }) => event);

  const furthest = [...steps].reverse().find((step) => step.reached)!;
  const stage: Stage = jetCargoStage(estado) ?? furthest.milestone.stage;
  const weight = Number(text(order.peso, 20).replace(',', '.'));
  const people = {
    sender_name: text(order.nombrecliente), receiver_name: text(order.consignatario), receiver_address: text(order.direccion, 200),
    signed_by: stage === 'delivered' ? text(order.recepcionista) : '',
  };
  return {
    status: languageStageStatus(stage),
    current_stage: stage,
    current_stage_source: 'carrier_map',
    ...(estado ? { provider_code: estado } : {}),
    last_status_text: estado || furthest.milestone.wording,
    last_update: null,
    ...(ordered[0] ? { last_update_local: ordered[0].local_time } : {}),
    expected_delivery: null,
    ...(Number.isFinite(weight) && weight > 0 && weight < 100_000 ? { weight_kg: weight } : {}),
    ...Object.fromEntries(Object.entries(people).filter(([, value]) => value)),
    ...(ordered.length ? {} : { summary_only: true }),
    events: ordered,
  };
}
