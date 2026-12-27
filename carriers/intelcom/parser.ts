import { normalizeTrackingNumber } from '../../core/detection/index.js';
import { IndeterminateError, InvalidInputError, NotFoundError, SchemaError } from '../../core/errors/index.js';
import type { CarrierEvent, CarrierResult } from '../../core/result/index.js';
import { waitingReason } from '../../core/result/waitingReason.js';
import { classifyWording, languageStageStatus, type Stage } from '../../core/status/index.js';
import { DateTime } from 'luxon';
import { epochMillisTime, explicitOffsetTime } from '../../core/time/index.js';
import { clean, cleanScalar, textFromHtml } from '../../core/transport/index.js';
import { isRecord, type JsonObject } from '../../core/types.js';
import { intelcomCodeStage } from './status.js';

/**
 * One national Dragonfly tracking service. Canada and the Netherlands run the
 * same public service contract on separate backends.
 */
export interface DragonflyService {
  /** The provider errors name. */
  provider: string;
  /** The name error messages use. */
  name: string;
  /** The stage of a status code the service is known to send, with the English label beside it. */
  codeStage: (code: string, label: string) => Stage | undefined;
  /** Clients the service's tracking page names, by client code. */
  clients: Readonly<Record<string, string>>;
}

const PROVIDER = 'Intelcom / Dragonfly';
// Clients the tracking page names as "Package from …". It names no other
// client code, so neither does the adapter.
const SHOWN_CLIENTS: Readonly<Record<string, string>> = {
  AMAZON: 'AMAZON', BKDEPOT: 'Book Depot', BROWNS: 'BROWNS', CANTIRE: 'Canadian Tire', DYNAMITE: 'DYNAMITE',
  GTIGER: 'Giant Tiger', INDITEX: 'INDITEX', JARJAFL: 'Jarja Floral', JEANCOUTU: 'Jean Coutu', LATULIPPE: 'LATULIPPE',
  NSPRSO: 'Nespresso', PINKCH: 'TBMBM', QCLS: 'Québec Loisirs', REPCLR: 'Replicolor', SIMONS: 'SIMONS',
  WALMART: 'WALMART', WOOFPACK: 'Woof Pack',
};

// The stages of a parcel that is, or was, with the driver of its round.
const DRIVEN: ReadonlySet<string | undefined> = new Set<Stage>(['out_for_delivery', 'failed_attempt', 'delivered']);
// A delivery's sentence that says where the parcel is, not that somebody took it.
const LEFT = /^It was left /i;

export function normalizeIntelcomNumber(raw: string): string {
  const number = normalizeTrackingNumber(raw);
  if (!/^[A-Z0-9]{6,40}$/.test(number)) throw new InvalidInputError(PROVIDER, 'Intelcom requires an alphanumeric tracking number');
  return number;
}

function scanTime(value: unknown) {
  if (typeof value === 'number') {
    return Number.isSafeInteger(value) && value >= 1_000_000_000_000 && value < 10_000_000_000_000
      ? epochMillisTime(value) : null;
  }
  const clock = clean(value, 64);
  const match = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?(?:Z|[+-](\d{2}):?(\d{2}))$/i.exec(clock);
  if (!match) return null;
  // Luxon normalizes malformed offsets, so establish their bounds first.
  if (match[1] !== undefined && (Number(match[1]) > 14 || Number(match[2]) > 59
    || (Number(match[1]) === 14 && Number(match[2]) !== 0))) return null;
  return explicitOffsetTime(clock);
}

/** An English label without its `{…}` tokens, which the tracking page fills from the scan's address. */
const labelText = (value: unknown) => textFromHtml(clean(value).replace(/\{[^}]+\}/g, '')).trim();

/** The service's sentence about a delivery: where the parcel was left, or that somebody took it. */
function dropoffOf(raw: JsonObject): string {
  return isRecord(raw.dropoff) && isRecord(raw.dropoff.label) ? labelText(raw.dropoff.label.en) : '';
}

/** That sentence without its greetings: "Great news! Your package has been delivered today. It was left at your porch or outdoor entrance. Happy unboxing!" */
const withoutGreetings = (dropoff: string): string => dropoff
  .replace(/^Great news! Your (?:package|parcel) has been delivered today\.\s*/i, '').replace(/\s*Happy unboxing!$/i, '').replace(/\.$/, '');

/**
 * Why a round did not deliver the parcel, from the service's sentence: "We attempted to deliver your package today but
 * the business was closed. Don't worry! …". One that "didn’t go as planned" gives no reason.
 */
function failureReason(sentence: string): string {
  const reason = /^We attempted to deliver your (?:package|parcel) today but (?:were )?(?!it didn[’']t go as planned)([^.!]+)/i.exec(sentence)?.[1]?.trim() ?? '';
  return reason && reason[0]!.toUpperCase() + reason.slice(1);
}

/** The service's longer sentence about a status, which says what happens next. */
const sentenceOf = (raw: JsonObject): string =>
  isRecord(raw.labels) && isRecord(raw.labels.longLabel) ? labelText(raw.labels.longLabel.en) : '';

/** The town, state and postcode a scan's address gives, as an address writes them: "Sampleville, QC X0X 0X0". */
function townOf(raw: JsonObject): string {
  const address = isRecord(raw.package_location) && isRecord(raw.package_location.address) ? raw.package_location.address : {};
  const town = clean(address.city, 80), state = clean(address.state, 40) || clean(address.state_province, 40);
  return town && [town, [state, cleanScalar(address.zip, 16)].filter(Boolean).join(' ')].filter(Boolean).join(', ');
}

/** One scan. `latest` is the current status, which can carry the delivery's sentence when its copy in the history does not. */
function scan(raw: unknown, service: DragonflyService, latest: unknown = raw): CarrierEvent {
  if (!isRecord(raw) || cleanScalar(raw.status) === '' || !/^-?\d+(?:\.\d+)?$/.test(cleanScalar(raw.step))) {
    throw new SchemaError(service.provider, `${service.name} returned an invalid status`);
  }
  const labels = isRecord(raw.labels) ? raw.labels : {};
  const nested = isRecord(labels.shortLabel) ? labels.shortLabel : {};
  const direct = isRecord(raw.shortLabel) ? raw.shortLabel : {};
  const description = labelText(clean(nested.en) || clean(direct.en));
  if (!description) throw new SchemaError(service.provider, `${service.name} returned no English milestone label`);
  const code = cleanScalar(raw.statusCode) || cleanScalar(raw.status);
  // The delivered flag also marks a return collected from the customer.
  const stage = service.codeStage(code, description) ?? (raw.isDelivered === true && raw.task_type !== 'last_mile_pickup' ? 'delivered' : undefined);
  const mapped = stage ? { stage, source: 'carrier_map' } : classifyWording(description, 'pending');
  const time = scanTime(raw.timestamp);
  const same = isRecord(latest) && latest.timestamp === raw.timestamp && latest.status === raw.status ? latest : raw;
  const dropoff = mapped.stage === 'delivered' ? dropoffOf(raw) || dropoffOf(same) : '';
  const attempt = mapped.stage === 'failed_attempt' ? sentenceOf(raw) : '';
  const note = withoutGreetings(dropoff) || failureReason(attempt);
  const location = townOf(raw);
  return { description: note ? `${description} (${note})` : description, ...(note ? { original_description: dropoff || attempt } : {}),
    ...(location ? { location } : {}), provider_code: code, ...(time ? { time: time.iso } : { provider_time_text: cleanScalar(raw.timestamp) || undefined }),
    ...(mapped.source !== 'none' ? { stage: mapped.stage, stage_source: mapped.source } : {}) };
}

/**
 * The estimate the tracking page shows: a time window once a driver has the
 * parcel, otherwise a day. It shows none for pickups, problems or deliveries,
 * nor once the window has passed.
 */
function estimate(result: JsonObject, latest: JsonObject, after: number | null): Pick<CarrierResult, 'expected_delivery' | 'expected_delivery_from'> {
  const type = latest.etaType;
  if (latest.showEta !== true || (type !== 'time' && type !== 'period') || latest.isDelivered === true
    || latest.task_type === 'last_mile_pickup' || !(Number(cleanScalar(latest.step)) > 0) || !isRecord(result.public_eta)) return {};
  const from = typeof result.public_eta.from === 'string' ? explicitOffsetTime(result.public_eta.from) : null;
  const to = typeof result.public_eta.to === 'string' ? explicitOffsetTime(result.public_eta.to) : null;
  const end = to ?? from;
  if (!end || (from && to && to.timestamp < from.timestamp) || (after !== null && end.timestamp < after)) return {};
  if (type === 'time') return { expected_delivery: end.iso, ...(from && to && from.timestamp !== to.timestamp ? { expected_delivery_from: from.iso } : {}) };
  // A day is taken in the timezone of the service's own estimate.
  const clock = typeof result.eta === 'string' && explicitOffsetTime(result.eta) ? DateTime.fromISO(clean(result.eta, 64), { setZone: true }) : null;
  if (!clock?.isValid) return {};
  const day = (time: { timestamp: number }) => DateTime.fromMillis(time.timestamp, { zone: clock.zone }).toISODate();
  const last = day(end); const first = from ? day(from) : null;
  return last ? { expected_delivery: last, ...(first && first !== last ? { expected_delivery_from: first } : {}) } : {};
}

const INTELCOM: DragonflyService = { provider: PROVIDER, name: 'Intelcom', codeStage: intelcomCodeStage, clients: SHOWN_CLIENTS };

export function parseIntelcom(payload: unknown, rawNumber: string): CarrierResult {
  return parseDragonflyTracking(payload, normalizeIntelcomNumber(rawNumber), INTELCOM);
}

/** Reads a reply of a national Dragonfly tracking service for a normalized number. */
export function parseDragonflyTracking(payload: unknown, number: string, service: DragonflyService): CarrierResult {
  const { provider, name } = service;
  if (!isRecord(payload) || typeof payload.success !== 'boolean' || !isRecord(payload.data)) throw new SchemaError(provider, `${name} returned an invalid envelope`);
  if (!payload.success) {
    if (payload.data.code === 'not_found' && payload.data.result === null) throw new NotFoundError(provider);
    throw new IndeterminateError(provider, `${name} did not complete the lookup`);
  }
  const result = payload.data.result;
  if (!isRecord(result) || clean(result.tracking_id) !== number) throw new SchemaError(provider, `${name} returned a different shipment`);
  const latest = scan(result.last_status, service);
  const latestRaw = result.last_status as JsonObject;
  const history = result.status_list ?? [];
  if (!Array.isArray(history) || history.length > 1000) throw new SchemaError(provider, `${name} returned an invalid history`);
  const events = history.map(row => scan(row, service, result.last_status));
  if (!events.length && !latest.time) throw new IndeterminateError(provider, `${name} returned no dated shipment activity`);
  // A return collected from the customer goes to the client, which is then its recipient, not its sender:
  // null drops the client an earlier check named.
  const collected = [latestRaw, ...(history as unknown[])].some(row => isRecord(row) && row.task_type === 'last_mile_pickup');
  const client = typeof result.client_code === 'string' && Object.hasOwn(service.clients, result.client_code) ? service.clients[result.client_code] : undefined;
  // The recipient the service names, unless the parcel is a return collected from them.
  const receiver = collected ? '' : clean(result.recipient_name, 160);
  // The town of a round or a delivery is the recipient's.
  const door = !collected ? [latestRaw, ...(history as JsonObject[])].find((row, index) => {
    const stage = (index ? events[index - 1]! : latest).stage;
    return (stage === 'out_for_delivery' || stage === 'delivered') && townOf(row);
  }) : undefined;
  const address = townOf(door ?? {});
  // Who has the parcel on its round, or brought it: the page writes the name into "{driver} has delivered your package."
  const driver = !collected && DRIVEN.has(latest.stage) ? clean(result.driver_name, 80) : '';
  const left = latest.stage === 'delivered' ? withoutGreetings(dropoffOf(latestRaw)) : '';
  const output: CarrierResult = { status: latest.stage ? languageStageStatus(latest.stage as Stage) : 'unknown',
    last_status_text: latest.description!, ...waitingReason(latest.stage, sentenceOf(latestRaw)), last_update: latest.time ?? null,
    ...(latest.stage ? { current_stage: latest.stage, current_stage_source: latest.stage_source } : {}),
    ...(latest.stage === 'delivered' && latest.time ? { delivered_at: latest.time } : {}),
    ...estimate(result, latestRaw, latest.time ? Date.parse(latest.time) : null),
    ...(collected ? { sender_name: null } : client ? { sender_name: client } : {}),
    ...(receiver ? { receiver_name: receiver } : {}),
    ...(address ? { receiver_address: address } : {}),
    ...(/\p{L}/u.test(driver) ? { courier_name: driver } : {}),
    ...(LEFT.test(left) ? { delivery_note: left } : {}),
    ...(events.length ? { events: events.slice(0, 100) } : { summary_only: true, events: [] }) };
  return output;
}
