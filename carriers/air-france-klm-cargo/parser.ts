/**
 * The reply of the myCargo tracker of Air France, KLM and Martinair, www.afklcargo.com: a list of the one waybill asked,
 * with its airports, pieces, weight, planned flights and a milestone an event at the station's clock with its offset.
 */
import { IndeterminateError, InvalidInputError, SchemaError } from '../../core/errors/index.js';
import { hasMod7CheckDigit } from '../../core/detection/numericChecksums.js';
import type { CarrierResult } from '../../core/result/index.js';
import { plannedEvents } from '../../core/result/planned.js';
import { clean } from '../../core/transport/text.js';
import { isRecord } from '../../core/types.js';
import { datedWaybillHistory, type DatedMove } from '../biman-bangladesh/champHistory.js';
import { milestoneStage, milestoneWording } from './status.js';

export const PROVIDER = 'air-france-klm-cargo';
export const NAME = 'Air France KLM Martinair Cargo';
const MAX_EVENTS = 500;
/** How the page joins a milestone and its flight. */
const FLIGHT: Readonly<Record<string, string>> = { PRE: 'for', MAN: 'to', DEP: 'on', ARR: 'from', RCF: 'from' };

/** An air waybill of Air France (057), KLM (074) or Martinair (129) as eleven digits, its serial ending with the check digit. */
export function airFranceKlmWaybill(raw: string): string {
  const waybill = typeof raw === 'string' && raw.length <= 40 ? raw.replace(/[\s-]/g, '') : '';
  if (!/^(?:057|074|129)\d{8}$/.test(waybill) || !hasMod7CheckDigit(waybill.slice(3))) {
    throw new InvalidInputError(PROVIDER, `Enter an ${NAME} air waybill: 057, 074 or 129, then eight digits`);
  }
  return waybill;
}

const record = (value: unknown): Record<string, unknown> => (isRecord(value) ? value : {});
const pad = (value: number) => String(value).padStart(2, '0');

/** `{ dateTime: { date: { year… }, time: { hour… } }, offset: { totalSeconds } }` as ISO time with its offset; null when absent. */
function stationTime(value: unknown): string | null {
  if (value == null) return null;
  const { dateTime, offset } = record(value), { date, time } = record(dateTime);
  const { year, month, day } = record(date), { hour, minute, second } = record(time), seconds = record(offset).totalSeconds;
  const parts = [year, month, day, hour, minute, second, seconds];
  if (!parts.every(Number.isInteger)) throw new SchemaError(PROVIDER, `${NAME} returned an invalid tracking date`);
  const [y, mo, d, h, mi, s, zone] = parts as [number, number, number, number, number, number, number];
  const wall = new Date(Date.UTC(y, mo - 1, d, h, mi, s)), local = `${y}-${pad(mo)}-${pad(d)}T${pad(h)}:${pad(mi)}:${pad(s)}`;
  if (y < 2001 || y > 2100 || wall.toISOString().slice(0, 19) !== local || Math.abs(zone) > 14 * 3600 || zone % 60) {
    throw new SchemaError(PROVIDER, `${NAME} returned an invalid tracking date`);
  }
  const minutes = Math.abs(zone) / 60;
  return `${local}${zone < 0 ? '-' : '+'}${pad(Math.floor(minutes / 60))}:${pad(minutes % 60)}`;
}

const code = (value: unknown, pattern: RegExp) => (typeof value === 'string' && pattern.test(value) ? value : '');
const airport = (value: unknown) => code(value, /^[A-Z]{3}$/);
const flightOf = (value: unknown) => code(value, /^[A-Z0-9]{2}\d{1,4}[A-Z]?$/);

/** The warehouse the page shows once the goods can be picked up. */
function warehouse(pickup: unknown): string {
  const { pickUpStationDetails, directTruckDelivery } = record(pickup), address = record(record(pickUpStationDetails).pickUpAddress);
  const line = (...values: unknown[]) => values.map((value) => clean(value, 200)).filter(Boolean).join(' ');
  if (directTruckDelivery === true) return '';
  return [line(address.streetLine1), line(address.streetLine2), line(address.postalCode, address.city)].filter(Boolean).join('\n');
}

/** Reads the tracker's reply for one waybill, eleven digits. */
export function parseAirFranceKlm(reply: unknown, waybill: string): CarrierResult {
  const found = Array.isArray(reply) && reply.length === 1 ? record(reply[0]) : null;
  const shipment = record(found?.shipment), milestones = record(found?.milestones).events;
  if (!found || typeof shipment.airWaybillNumber !== 'string' || !Array.isArray(milestones) || milestones.length > MAX_EVENTS) {
    throw new SchemaError(PROVIDER, `${NAME} returned an invalid tracking reply`);
  }
  if (shipment.airWaybillNumber.replace('-', '') !== waybill) throw new IndeterminateError(PROVIDER, `${NAME} answered for another waybill`);
  const characteristics = record(found.shipmentCharacteristics), total = Number(characteristics.totalPieceCount) || 0;

  const moves = milestones.map(record).flatMap((milestone): DatedMove[] => {
    // A milestone still to come is listed without a time.
    const time = stationTime(milestone.eventActualTime);
    if (!time) return [];
    const event = clean(milestone.eventCode, 40).toUpperCase();
    if (!event) throw new SchemaError(PROVIDER, `${NAME} returned a milestone without its code`);
    const kind = event === 'DIS' ? code(milestone.discrepancyCode, /^[A-Z]{4}$/) || event : event;
    const flight = FLIGHT[kind] ? flightOf(milestone.transportIdentifier) : '', stage = milestoneStage(kind), count = Number(milestone.totalPieceCount) || 0;
    const words = milestoneWording(kind) ?? kind, location = airport(milestone.eventLocation);
    return [{
      sequence: Number(milestone.sequence) || 0, ...(stage ? { stage } : {}), ...(count ? { pieces: { whole: total > 0 && count >= total, count } } : {}),
      ...(event === 'BKG' || event === 'FWB' ? { kind: 'booking' as const } : event === 'DEP' ? { kind: 'departure' as const } : {}),
      event: { time, description: flight ? `${words} ${FLIGHT[kind]} flight ${flight}` : words,
        ...(location ? { location } : {}), provider_code: kind },
    }];
  });
  if (!moves.length) throw new SchemaError(PROVIDER, `${NAME} returned a waybill without milestones`);

  const history = datedWaybillHistory(moves, total);
  const arrived = history.current_stage === 'ready_for_pickup' || history.current_stage === 'delivered';
  const ready = arrived ? null : stationTime(shipment.estimatedPickupTime), point = arrived ? warehouse(found.myCargoPickup) : '';
  const segments = record(found.flightPlan).segmentDetails;
  const planned = arrived || !Array.isArray(segments) ? [] : plannedEvents(segments.map(record).flatMap((segment) => {
    const time = segment.transportActualDepartureTime ? null : stationTime(segment.transportScheduledDepartureTime), flight = flightOf(segment.transportIdentifier);
    const [from, to] = [airport(segment.departureLocation), airport(segment.arrivalLocation)];
    return time && flight && from && to ? [{ time, description: `Flight ${flight} to ${to}`, location: from, stage: 'in_transit' }] : [];
  }));
  const { value: weight, unit } = record(characteristics.totalGrossWeight), product = clean(characteristics.airlineProductName, 80);
  return {
    ...history,
    ...(ready ? { expected_delivery: ready } : {}),
    ...(point ? { pickup_point: point } : {}),
    ...(planned.length ? { planned_events: planned } : {}),
    ...(typeof weight === 'number' && weight > 0 && unit === 'KG' ? { weight_kg: weight } : {}),
    ...(product ? { service_name: product } : {}),
  };
}
