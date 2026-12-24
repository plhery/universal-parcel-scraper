/**
 * Rangel's tracker. The tracking page at my.rangel.com/track/search/<number> asks
 * `ShippingServices/api/shipping/GetShippingDetailShortInfo/<number>`, which answers `hasError` and the shipment under
 * `responseObject`: its number, ids, state (`stateId`, with `trackingStateCode` 4 once delivered), the carrier that
 * delivers it, its references and its history (`history`: `stateId`, `effectiveDate`, the platform in
 * `localOccurrence`). A number it holds nothing for gets the same layout empty: shipment id 0 and no number. The page
 * words each state by its id from its translation file, recorded in statuses.json.
 *
 * Shipments of some integration systems keep a fuller history in `api/ExpeditionDetailService/GetExpeditionHistory`
 * (`schDateTime`, `status`), which the page shows instead when it has rows.
 *
 * The page asks `UtilsService/api/localizar/<number>` alongside, which answers a FedEx tracking address for a FedEx
 * number and opens it.
 */
import { carrierIdFromName } from '../../core/catalog/hints.js';
import { detectCarrierMatch } from '../../core/detection/index.js';
import { IndeterminateError, InvalidInputError, NoHistoryError, NotFoundError, SchemaError } from '../../core/errors/index.js';
import type { CarrierEvent, CarrierResult } from '../../core/result/index.js';
import { leadingScan } from '../../core/result/unstaged.js';
import { languageStageStatus, type Stage } from '../../core/status/index.js';
import { countryCode } from '../../core/time/index.js';
import type { CarrierStatusMap } from '../../core/status/statusMap.js';
import { clean } from '../../core/transport/text.js';
import { isRecord } from '../../core/types.js';
import statuses from './statuses.json' with { type: 'json' };

export const PROVIDER = 'Rangel';
export const RANGEL_MAX_BYTES = 1024 * 1024;
const MAX_EVENTS = 300;
// Rangel publishes no layout; the search box takes letters and digits.
const NUMBER = /^(?=[A-Z]*\d)[A-Z0-9]{5,40}$/;
// An ISO time, with or without seconds, fractions and an offset.
const CLOCK = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2}))?(?:\.\d+)?(Z|[+-]\d{2}:?\d{2})?$/;
/** Integration systems whose shipments the page reads the fuller history of. */
export const FULL_HISTORY_SYSTEMS: ReadonlySet<number> = new Set([2, 3, 4, 6, 14, 15]);
/** The reference type that holds the delivering carrier's own number. */
const CARRIER_CODE = 90;

const WORDINGS: ReadonlyMap<string, string> = new Map(statuses.entries.map((entry) => [entry.code, entry.wording]));
const STAGES: ReadonlyMap<string, Stage> = new Map(statuses.entries
  .flatMap((entry) => ('stage' in entry && typeof entry.stage === 'string' ? [[entry.code, entry.stage as Stage] as const] : [])));

/** Rangel's states by id, and those that keep the stage before them. */
export const statusMap: CarrierStatusMap = {
  stage: (code) => (code ? STAGES.get(code) : undefined),
  gaps: statuses.entries.flatMap((entry) => ('stage' in entry && entry.stage === null && 'note' in entry
    ? [{ code: entry.code, note: entry.note }] : [])),
};

const text = (value: unknown, max = 120): string => (typeof value === 'string' ? clean(value, max) : '');
const id = (value: unknown): string => (typeof value === 'number' && Number.isInteger(value) && value > 0 ? String(value)
  : typeof value === 'string' && /^\d{1,6}$/.test(value.trim()) && Number(value) > 0 ? String(Number(value)) : '');
/** The platform the page prints, which it leaves out when the field is blank or says null. */
const platform = (value: unknown): string => {
  const place = text(value, 80);
  return place && !/^null$/i.test(place) ? place : '';
};

/** A Rangel number, upper case and without spaces, as the search box takes it. */
export function normalizeRangelNumber(raw: string): string {
  const number = typeof raw === 'string' && raw.length <= 64 ? raw.toUpperCase().replace(/\s+/gu, '') : '';
  if (!NUMBER.test(number)) throw new InvalidInputError(PROVIDER, `${PROVIDER} numbers are 5 to 40 letters and digits`);
  return number;
}

/** A time: an instant when it states its offset, else a wall clock, checked as a real date and time. */
function readClock(value: unknown): Pick<CarrierEvent, 'time' | 'local_time'> | null {
  const match = CLOCK.exec(text(value, 40));
  if (!match) return null;
  const [year, month, day, hour, minute] = match.slice(1, 6).map(Number) as [number, number, number, number, number];
  const check = new Date(Date.UTC(year, month - 1, day, hour, minute));
  if (check.getUTCMonth() !== month - 1 || check.getUTCDate() !== day || check.getUTCHours() !== hour || year < 2000) return null;
  const wall = `${match[1]}-${match[2]}-${match[3]}T${match[4]}:${match[5]}:${match[6] ?? '00'}`;
  if (match[7]) {
    const offset = match[7] === 'Z' ? 'Z' : match[7].replace(/^([+-]\d{2}):?(\d{2})$/, '$1:$2');
    return { time: new Date(`${wall}${offset}`).toISOString() };
  }
  return { local_time: wall };
}

function readEvent(state: unknown, clock: unknown, place: string): CarrierEvent {
  const code = id(state);
  const when = readClock(clock);
  if (!code || !when) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid history row`);
  const stage = statusMap.stage(code, '');
  // A state the translation file does not word shows as its id.
  return { ...when, description: WORDINGS.get(code) ?? code, provider_code: code, ...(place ? { location: place } : {}),
    ...(stage ? { stage, stage_source: 'carrier_map' } : {}) };
}

/** The shipment under `responseObject`, or null for the empty one an unknown number gets. */
export function readShipment(body: string): Record<string, unknown> | null {
  let reply: unknown;
  try {
    reply = JSON.parse(body);
  } catch {
    throw new SchemaError(PROVIDER, `${PROVIDER} returned a reply that is not JSON`);
  }
  if (!isRecord(reply)) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid reply`);
  if (reply.hasError !== false) throw new IndeterminateError(PROVIDER, `${PROVIDER} refused the lookup`);
  const shipment = reply.responseObject;
  if (!isRecord(shipment)) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid shipment`);
  if ((shipment.shippingId === 0 || shipment.shippingId === null) && shipment.trackingNumber == null && shipment.stateId === 0) return null;
  if (!id(shipment.shippingId)) throw new SchemaError(PROVIDER, `${PROVIDER} returned a shipment without its id`);
  return shipment;
}

/** The ids the fuller history is asked by, when the shipment's integration system keeps one. */
export function fullHistoryQuery(shipment: Record<string, unknown>): URLSearchParams | null {
  const system = typeof shipment.integrationSystemID === 'number' ? shipment.integrationSystemID : Number.NaN;
  const client = id(shipment.intSysClientId);
  const operation = text(shipment.shippingOperationId, 20);
  if (!FULL_HISTORY_SYSTEMS.has(system) || !client || !operation || !/^[A-Z0-9]+$/i.test(operation)) return null;
  return new URLSearchParams({ clientId: client, EntityId: id(shipment.entityId) || '0', shippingId: id(shipment.shippingId), Operation: operation });
}

/** The fuller history's rows, or null when its reply is not a readable list. */
export function readFullHistory(body: string): CarrierEvent[] | null {
  try {
    const reply: unknown = JSON.parse(body);
    if (!isRecord(reply) || reply.hasError !== false || !Array.isArray(reply.responseObject) || reply.responseObject.length > MAX_EVENTS) return null;
    // The page prints a row's signature beside its state; it is a person's name and is left out.
    return reply.responseObject.map((row) => {
      if (!isRecord(row)) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid history row`);
      return readEvent(row.status, row.schDateTime, '');
    });
  } catch {
    return null;
  }
}

/** The delivering carrier's number, when Rangel names a carrier the catalog tracks and the number is one of its own. */
function handoff(shipment: Record<string, unknown>, own: string): { delivery_carrier: string; delivery_tracking_number: string } | null {
  const name = isRecord(shipment.carrier) ? text(shipment.carrier.name, 64) : '';
  const partner = name ? carrierIdFromName(name) : undefined;
  const reference: unknown = Array.isArray(shipment.references)
    ? shipment.references.find((row) => isRecord(row) && Number(row.referenceTypeId) === CARRIER_CODE) : undefined;
  const number = isRecord(reference) ? text(reference.reference, 64).toUpperCase().replace(/\s+/gu, '') : '';
  if (!partner || partner === 'rangel' || !number || number === own || !/^[A-Z0-9]{6,40}$/.test(number)) return null;
  return (detectCarrierMatch(number).candidates as string[]).includes(partner) ? { delivery_carrier: partner, delivery_tracking_number: number } : null;
}

/** Whether the shipment answers the number asked: its own number, the client's reference or one of its references. */
function answers(shipment: Record<string, unknown>, number: string): boolean {
  const same = (value: unknown) => typeof value === 'string' && value.toUpperCase().replace(/\s+/gu, '') === number;
  return same(shipment.trackingNumber) || same(shipment.clientReference)
    || (Array.isArray(shipment.references) && shipment.references.some((row) => isRecord(row) && same(row.reference)));
}

/**
 * The shipment's history newest first and its state. `full` is the fuller history, when it has rows. The
 * shipper, the recipient's town, who signed and the weight are read; the references are not.
 */
export function parseRangelShipment(shipment: Record<string, unknown>, raw: string, full: CarrierEvent[] | null = null): CarrierResult {
  const number = normalizeRangelNumber(raw);
  if (!answers(shipment, number)) throw new IndeterminateError(PROVIDER, `${PROVIDER} answered for another shipment`);
  const rows = shipment.history ?? [];
  if (!Array.isArray(rows) || rows.length > MAX_EVENTS) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid history`);
  const short = rows.map((row) => {
    if (!isRecord(row)) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid history row`);
    return readEvent(row.stateId, row.effectiveDate, platform(row.localOccurrence));
  });
  const seen = new Set<string>();
  const events = (full?.length ? full : short).filter((event) => {
    const key = JSON.stringify([event.time ?? event.local_time, event.provider_code, event.location]);
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
  // Newest first; the reply's own order breaks ties.
  const sortKey = (event: CarrierEvent) => event.time ?? event.local_time!;
  events.sort((a, b) => (sortKey(a) < sortKey(b) ? 1 : sortKey(a) > sortKey(b) ? -1 : 0));

  const partner = handoff(shipment, number);
  const state = id(shipment.stateId);
  // The shipment's own state, else the page's delivered step, else the scans.
  const stated = state ? statusMap.stage(state, '') : undefined;
  const parcel = stated ?? (shipment.trackingStateCode === 4 ? 'delivered' as const : undefined);
  const lead = leadingScan(events, statusMap);
  const stage = parcel ?? (lead?.stage as Stage | undefined);
  const latest = events[0];
  const wording = state ? WORDINGS.get(state) : undefined;
  if (!latest && !parcel) {
    throw new NoHistoryError(PROVIDER, undefined, { reason: 'listed',
      ...(partner ? { deliveryCarrier: partner.delivery_carrier, deliveryTrackingNumber: partner.delivery_tracking_number } : {}) });
  }
  // The page shows `receptor` under "signed by", a row's `receiverName` beside that row, and the weight in kilograms.
  const handover: unknown = rows.find((row) => isRecord(row) && statusMap.stage(id(row.stateId), '') === 'delivered' && text(row.receiverName));
  const signer = stage === 'delivered' ? text(shipment.receptor) || text(isRecord(handover) ? handover.receiverName : '') : '';
  const country = countryCode(text(shipment.recipientCountryDescription));
  const people = {
    ...(text(shipment.shipperName) ? { sender_name: text(shipment.shipperName) } : {}),
    ...(text(shipment.recipientLocale) ? { receiver_address: text(shipment.recipientLocale) } : {}),
    ...(country ? { destination_country: country } : {}),
    ...(signer ? { signed_by: signer } : {}),
    ...(typeof shipment.weight === 'number' && shipment.weight > 0 ? { weight_kg: shipment.weight } : {}),
  };
  const summary = {
    status: stage ? languageStageStatus(stage) : 'unknown' as const,
    ...(stage ? { current_stage: stage, current_stage_source: 'carrier_map' } : {}),
    last_status_text: wording ?? latest?.description ?? null,
    ...(state ? { provider_code: state } : {}),
    ...(partner ?? {}),
    ...people,
  };
  if (!latest) return { ...summary, last_update: null, expected_delivery: null, summary_only: true, events: [] };
  return {
    ...summary,
    last_update: latest.time ?? null,
    ...(latest.local_time ? { last_update_local: latest.local_time } : {}),
    expected_delivery: null,
    events,
  };
}

const SENT_TO_FEDEX = `${PROVIDER} sends this number to FedEx`;

/** Whether an error is the hand-over of a FedEx number Rangel holds no shipment for. */
export function sentToFedex(error: unknown): boolean {
  return error instanceof NoHistoryError && error.deliveryCarrier === 'fedex' && error.message === SENT_TO_FEDEX;
}

/** What `localizar` answers for a number with no Rangel shipment: FedEx's tracker, for a FedEx number. */
export function readRedirect(body: string, number: string): never {
  let reply: unknown;
  try {
    reply = JSON.parse(body);
  } catch {
    throw new SchemaError(PROVIDER, `${PROVIDER} returned a reply that is not JSON`);
  }
  if (!isRecord(reply) || reply.hasError !== false || typeof reply.responseObject !== 'string') {
    throw new IndeterminateError(PROVIDER, `${PROVIDER} refused the lookup`);
  }
  const target = reply.responseObject.trim();
  if (!target) throw new NotFoundError(PROVIDER);
  let url: URL | null;
  try {
    url = new URL(target);
  } catch {
    url = null;
  }
  const fedex = url && url.protocol === 'https:' && /(^|\.)fedex\.com$/i.test(url.hostname)
    && url.searchParams.get('tracknumbers')?.toUpperCase() === number;
  if (fedex && (detectCarrierMatch(number).candidates as string[]).includes('fedex')) {
    throw new NoHistoryError(PROVIDER, SENT_TO_FEDEX, { deliveryCarrier: 'fedex', deliveryTrackingNumber: number });
  }
  throw new IndeterminateError(PROVIDER, `${PROVIDER} sends this number to another tracker`);
}
