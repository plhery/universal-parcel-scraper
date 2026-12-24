import { DateTime } from 'luxon';
import { normalizeTrackingNumber } from '../../core/detection/index.js';
import { isValidUpsTrackingNumber } from '../../core/detection/ups.js';
import { IndeterminateError, InputRequiredError, InvalidInputError, NotFoundError, SchemaError } from '../../core/errors/index.js';
import { courierFields } from '../../core/result/courier.js';
import type { CarrierEvent, CarrierResult } from '../../core/result/index.js';
import { languageStageStatus, type Stage } from '../../core/status/index.js';
import { clean } from '../../core/transport/index.js';
import { decodeTurboStream } from '../../core/transport/turboStream.js';
import { isRecord } from '../../core/types.js';
import { ninetynineIncident, ninetynineStage, ninetynineWording } from './status.js';

export const PROVIDER = '99minutos';
// The reply holds one shipment's record and its history, a list of short rows.
export const NINETYNINE_MAX_BYTES = 1_000_000;
// A guía is the shipment's tracking id: nine or ten digits in every known
// sample. The search also resolves shops' order references, which are never
// taken here: they can name another shop's parcel.
const NUMBER = /^[1-9]\d{6,9}$/;
const MAX_ROWS = 500;
const MAX_EVENTS = 100;
const RECIPIENT_CHECK = '99minutos asks for the recipient’s email, phone or name before it shows this shipment';
// Statuses on the way from a station on, whose estimate is a delivery day; on the way back to the shop it is none.
const ESTIMATED: ReadonlySet<string> = new Set(['Warehouse', 'Linehaul', 'P99', 'ToP99', 'ToDelivery', 'UnsuccessfulDelivery']);
// The zone that gives an estimate its day, for the countries whose estimates were seen. The tracker uses the
// viewer's own; Mexico's is the carrier's home zone.
const ESTIMATE_ZONES: Readonly<Record<string, string>> = {
  MEX: 'America/Mexico_City', COL: 'America/Bogota', ARG: 'America/Argentina/Buenos_Aires',
};

/** A guía the tracker can look up: digits only, as the search takes them. */
export function normalizeNinetynineNumber(raw: string): string {
  const number = raw.length <= 64 ? normalizeTrackingNumber(raw.trim()) : '';
  if (!NUMBER.test(number)) throw new InvalidInputError(PROVIDER, '99minutos guías are seven to ten digits');
  return number;
}

/** An optional text field; any other value is a changed reply. */
function text(row: Record<string, unknown>, key: string, maxLength = 200): string {
  const value = row[key];
  if (value === null || value === undefined) return '';
  if (typeof value !== 'string') throw new SchemaError(PROVIDER, `99minutos returned an invalid ${key}`);
  return clean(value, maxLength);
}

/** A tracking id, which the service sends as a number. */
function trackingId(value: unknown): string {
  return typeof value === 'number' && Number.isSafeInteger(value) ? String(value)
    : typeof value === 'string' && /^\d{1,20}$/.test(value) ? value : '';
}

/** An instant with its own offset, to the second; null when it has none. */
function instant(value: string): { time: string; timestamp: number } | null {
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d{1,9})?)?(?:Z|[+-]\d{2}:\d{2})$/i.test(value)) return null;
  const parsed = DateTime.fromISO(value, { setZone: true });
  if (!parsed.isValid) return null;
  const second = parsed.set({ millisecond: 0 });
  return { time: second.toISO({ suppressMilliseconds: true }), timestamp: second.toMillis() };
}

/** The guía's record and history in the tracker's reply. */
export interface NinetynineDetail { readonly order: unknown; readonly history: unknown }

/**
 * What the tracker answers a search for the requested guía with: a React Router stream whose `kind` is
 * `detail` with the shipment, `not-found`, `validate` when the recipient must be identified first, `multiple`
 * for a list of shipments, or `error` for a lookup that failed. The shipment must be the guía's own: the search
 * also finds shops' order references, which can name another shop's parcel.
 */
export function readNinetynineReply(stream: string, raw: string): NinetynineDetail {
  const number = normalizeNinetynineNumber(raw);
  const decoded = decodeTurboStream(stream, PROVIDER);
  const data = isRecord(decoded) ? decoded.data : undefined;
  if (!isRecord(data)) throw new SchemaError(PROVIDER, '99minutos returned a reply without its answer');
  switch (data.kind) {
    case 'not-found': throw new NotFoundError(PROVIDER);
    case 'validate': throw new InputRequiredError(PROVIDER, 'recipient verification', RECIPIENT_CHECK);
    case 'error': throw new IndeterminateError(PROVIDER, '99minutos did not complete the lookup');
    case 'multiple': throw new IndeterminateError(PROVIDER, '99minutos found more than one shipment');
    case 'detail': break;
    default: throw new SchemaError(PROVIDER, '99minutos returned an answer it did not give before');
  }
  const { detail } = data;
  if (!isRecord(detail)) throw new SchemaError(PROVIDER, '99minutos returned a shipment without its record');
  // The page shows a shipment whose record did not come as one it could not open.
  if (detail.remoteOrder === null || detail.remoteOrder === undefined) {
    throw new IndeterminateError(PROVIDER, '99minutos did not open the shipment its search found');
  }
  if (detail.selectedGuide !== null && detail.selectedGuide !== undefined && trackingId(detail.selectedGuide) !== number) {
    throw new IndeterminateError(PROVIDER, '99minutos matched the number to another shipment');
  }
  return { order: detail.remoteOrder, history: detail.remoteHistory ?? [] };
}

/** The parts of the shipment's record the adapter reads. */
export interface NinetynineSummary {
  readonly status: string;
  readonly code: number | null;
  readonly country: string;
  readonly eta: number | null;
  /** UPS's number of a parcel UPS carries abroad. */
  readonly handoff: string | null;
  /** Where the parcel goes: the street first, the address's last part on its own line. */
  readonly address: string;
}

/**
 * The shipment's record: the tracking id, the status name and code, the country, the estimate, the delivery type
 * and the destination's address. Its tracking id must be the guía. The shop's internal key is read only on an
 * international shipment, whose UPS number it is; the origin's address and the stations are never read.
 */
export function parseNinetynineSummary(payload: unknown, raw: string): NinetynineSummary {
  const number = normalizeNinetynineNumber(raw);
  if (!isRecord(payload)) throw new SchemaError(PROVIDER, '99minutos returned an unexpected summary');
  if (trackingId(payload.tracking_id) !== number) {
    throw new IndeterminateError(PROVIDER, '99minutos answered with a shipment the number does not identify');
  }
  const status = text(payload, 'status_web', 40);
  if (!status) throw new SchemaError(PROVIDER, '99minutos returned a summary without its status');
  const code = payload.status;
  if (code !== null && code !== undefined && !Number.isInteger(code)) throw new SchemaError(PROVIDER, '99minutos returned an invalid status code');
  const eta = text(payload, 'eta', 40);
  const estimate = eta ? instant(eta) : null;
  if (eta && !estimate) throw new SchemaError(PROVIDER, '99minutos returned an estimate without an offset');
  const ups = text(payload, 'delivery_type', 20) === 'INTR';
  const address = isRecord(payload.destination) ? clean(payload.destination.address, 300) : '';
  const key = ups ? normalizeTrackingNumber(text(payload, 'internal_key', 64)) : '';
  return {
    status, code: (code as number | null | undefined) ?? null, country: text(payload, 'country', 8).toUpperCase(),
    eta: estimate?.timestamp ?? null, handoff: key && isValidUpsTrackingNumber(key) ? key : null,
    address: address.replace(/,\s*([^,]*\p{L}[^,]*)$/u, '\n$1'),
  };
}

interface Row {
  readonly event: CarrierEvent & { time: string; description: string; provider_code: string };
  readonly timestamp: number;
  readonly index: number;
  /** The courier a round's remark names. */
  readonly courier: string;
  /** Who took the parcel, with their relation to the addressee, as a delivery's remark names them. */
  readonly signer: string;
}

/**
 * One row of the history: its status name, its clock, and the person its remark names: the courier of a round,
 * "Asignada a NAME", and who took the parcel, "Titular | NAME". The other remarks name the shop's collector and
 * stations' staff, and the evidence is the proof of delivery: neither is read.
 */
function rowOf(value: unknown, index: number): Row {
  if (!isRecord(value)) throw new SchemaError(PROVIDER, '99minutos returned an invalid history row');
  const status = text(value, 'status', 40);
  if (!status) throw new SchemaError(PROVIDER, '99minutos returned a history row without its status');
  const clock = instant(text(value, 'created_at', 40));
  if (!clock) throw new SchemaError(PROVIDER, '99minutos returned a history row without an offset clock');
  const stage = ninetynineStage(status);
  const remark = isRecord(value.metadata) ? clean(value.metadata.comment, 400) : '';
  const [relation, taker] = /^([^|]*)\|([^|]*\p{L}[^|]*)$/u.exec(status === 'Delivery' ? remark : '')?.slice(1).map((part) => part.trim()) ?? [];
  return {
    event: { time: clock.time, description: ninetynineWording(status) ?? status, provider_code: status,
      ...(stage ? { stage, stage_source: 'carrier_map' } : {}) },
    timestamp: clock.timestamp,
    index,
    courier: status === 'ToDelivery' ? /^Asignada a\s+(.*\p{L}.*)$/iu.exec(remark)?.[1]?.trim() ?? '' : '',
    signer: taker ? [taker, relation && `(${relation})`].filter(Boolean).join(' ') : '',
  };
}

/** The estimate's day, on the way to the recipient and not older than the newest row. */
function estimatedDay(summary: NinetynineSummary, newest: Row | undefined): string | null {
  if (summary.eta === null || !ESTIMATED.has(summary.status) || ninetynineIncident(summary.code)) return null;
  const zone = ESTIMATE_ZONES[summary.country];
  if (!zone) return null;
  const day = DateTime.fromMillis(summary.eta, { zone }).toISODate()!;
  if (newest && day < DateTime.fromMillis(newest.timestamp, { zone }).toISODate()!) return null;
  return day;
}

/**
 * A shipment from its record and its history, which the tracker gives oldest first. Rows are listed newest
 * first, once each. The record's status decides the stage, and an incident's code makes it a problem.
 */
export function parseNinetynine(summary: NinetynineSummary, history: unknown, raw: string): CarrierResult {
  normalizeNinetynineNumber(raw);
  if (!Array.isArray(history) || history.length > MAX_ROWS) throw new SchemaError(PROVIDER, '99minutos returned an invalid history');
  const seen = new Set<string>();
  const rows = (history as unknown[]).map(rowOf)
    .filter((row) => {
      const key = `${row.event.time}|${row.event.provider_code}`;
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    })
    // Newest first; of two rows on one clock, the later in the reply is newer.
    .sort((left, right) => right.timestamp - left.timestamp || right.index - left.index);
  const events = rows.map((row) => row.event);
  const newest = rows[0];
  const incident = ninetynineIncident(summary.code);
  const named = ninetynineStage(summary.status);
  const staged = rows.find((row) => row.event.stage)?.event.stage as Stage | undefined;
  const stage: Stage | undefined = incident ? 'exception' : named ?? staged;
  const wording = ninetynineWording(incident ? 'NotShowIncidence' : summary.status);
  const delivered = stage === 'delivered' ? rows.find((row) => row.event.provider_code === 'Delivery') : undefined;
  return {
    status: stage ? languageStageStatus(stage) : 'unknown',
    ...(stage ? { current_stage: stage, current_stage_source: 'carrier_map' } : {}),
    last_status_text: wording ?? newest?.event.description ?? summary.status,
    ...(events.length ? {} : { provider_code: summary.status, summary_only: true }),
    last_update: newest?.event.time ?? null,
    expected_delivery: estimatedDay(summary, newest),
    ...(delivered ? { delivered_at: delivered.event.time } : {}),
    ...(delivered?.signer ? { signed_by: delivered.signer } : {}),
    ...(summary.address ? { receiver_address: summary.address } : {}),
    ...courierFields(rows.map((row) => row.courier ? { name: row.courier } : null)),
    ...(summary.handoff ? { delivery_carrier: 'ups', delivery_tracking_number: summary.handoff } : {}),
    events: events.slice(0, MAX_EVENTS),
    ...(events.length > MAX_EVENTS ? { history_truncated: true } : {}),
  };
}
