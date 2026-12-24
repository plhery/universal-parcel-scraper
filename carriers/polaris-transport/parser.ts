import { normalizeTrackingNumber } from '../../core/detection/index.js';
import { ChallengeError, IndeterminateError, InvalidInputError, NoHistoryError, NotFoundError, SchemaError } from '../../core/errors/index.js';
import type { CarrierEvent, CarrierResult } from '../../core/result/index.js';
import { languageStageStatus } from '../../core/status/index.js';
import { explicitOffsetTime, type ParsedTime } from '../../core/time/index.js';
import { clean } from '../../core/transport/index.js';
import { isRecord } from '../../core/types.js';
import { polarisStage, polarisWording } from './status.js';

export const PROVIDER = 'polaris-transport';
// The trace's reply is under a kilobyte.
export const POLARIS_MAX_BYTES = 64 * 1024;

// A PRO as the trace page reads it: a letter, P for the cross-border freight whose customs papers
// the page follows, J or L for the services it shows without them, then digits.
const NUMBER = /^[PJL]\d{6,9}$/;
// The trace's answer for a PRO it does not hold: "Sorry, your Probill number could not be found. …"
const NOT_FOUND = /\bProbill number could not be found\b/i;
// Firewall and bot check pages, which could stand in for the reply.
const CHALLENGE = /_cf_chl_opt|cf-turnstile|\/cdn-cgi\/challenge-platform\/|_Incapsula_Resource|requested URL was rejected|<title>\s*(?:Just a moment|Attention Required|Access Denied|Request Rejected|403 Forbidden)/i;
// A town and its state or province, as the trace gives them: "BRAMPTON, ON".
const PLACE = /^\p{L}[\p{L} .'-]{0,59}, [A-Z]{2}$/u;
const POUNDS = /^\d{1,6}(?:\.\d+)?$/;
const POUNDS_TO_KG = 0.453_592_37;

/** A Polaris PRO: P, J or L and digits, as typed; the trace page drops spaces. */
export function normalizePolarisNumber(raw: string): string {
  const number = typeof raw === 'string' && raw.length <= 64 ? normalizeTrackingNumber(raw) : '';
  if (!NUMBER.test(number)) throw new InvalidInputError(PROVIDER, 'Polaris PROs are P, J or L followed by digits');
  return number;
}

/** A text field, empty for null. */
function text(reply: Record<string, unknown>, name: string, maxLength = 120): string {
  const value = reply[name];
  if (value === null || value === undefined) return '';
  if (typeof value !== 'string') throw new SchemaError(PROVIDER, `Polaris returned an invalid ${name}`);
  return clean(value, maxLength);
}

/** An instant with the offset the trace states, or null when the field is empty. */
function instant(reply: Record<string, unknown>, name: string): ParsedTime | null {
  const value = text(reply, name, 40);
  if (!value) return null;
  const parsed = explicitOffsetTime(value, 40);
  if (!parsed) throw new SchemaError(PROVIDER, `Polaris returned an invalid ${name}`);
  return parsed;
}

const placeOf = (value: string): { location?: string } => (PLACE.test(value) ? { location: value } : {});

function weightKg(value: string): number | null {
  const pounds = POUNDS.test(value) ? Number(value) : Number.NaN;
  return Number.isFinite(pounds) && pounds > 0 ? Math.round(pounds * POUNDS_TO_KG * 1000) / 1000 : null;
}

function parseJson(body: string): unknown {
  try {
    return JSON.parse(body);
  } catch (cause) {
    if (CHALLENGE.test(body.slice(0, 64_000))) throw new ChallengeError(PROVIDER, 'Polaris answered with a block page');
    throw new SchemaError(PROVIDER, 'Polaris returned a trace reply that is not JSON', { cause });
  }
}

/**
 * The reply of Polaris's trace service (`TraceAPI/Trace`) for one PRO: the
 * shipment's TruckMate status, its towns, its pickup and delivery with the
 * offset the service states, the scheduled windows, pallets, weight and the
 * customs papers' receipt. It has no scan history: the pickup and the delivery
 * become the events, and the current status names the stage between them.
 * The message and a partner's tracking link are not read.
 */
export function parsePolaris(body: string, raw: string): CarrierResult {
  const number = normalizePolarisNumber(raw);
  const data = parseJson(body);
  const reply = isRecord(data) ? data.TRACE_API_Response : undefined;
  if (!isRecord(reply)) throw new SchemaError(PROVIDER, 'Polaris returned a reply without its trace');

  const error = text(reply, 'Error', 4);
  if (error === 'Y') {
    if (reply.Probill_Number === null && NOT_FOUND.test(text(reply, 'Message', 300))) throw new NotFoundError(PROVIDER);
    throw new SchemaError(PROVIDER, 'Polaris answered with an error it does not usually give');
  }
  if (error !== 'N') throw new SchemaError(PROVIDER, 'Polaris returned a trace without its answer');

  const probill = normalizeTrackingNumber(text(reply, 'Probill_Number', 32));
  if (!probill) throw new SchemaError(PROVIDER, 'Polaris returned a shipment without its PRO');
  if (probill !== number) throw new IndeterminateError(PROVIDER, 'Polaris answered for another shipment');

  const code = text(reply, 'Current_Status', 40);
  const staged = code ? polarisStage(code, number) : null;
  const stage = staged?.stage;
  const pickup = instant(reply, 'Actual_Pickup');
  const delivery = instant(reply, 'Actual_Delivery');
  const delivered = stage === 'delivered';

  const destination = text(reply, 'Destination');
  // The page shows the delivery where the freight is now, the destination before.
  const where = text(reply, 'Current_Location') || destination;
  const events: CarrierEvent[] = [];
  if (delivered && delivery) {
    events.push({ time: delivery.iso, ...placeOf(where), description: 'DELIVERED', stage: 'delivered', stage_source: 'carrier_map' });
  }
  if (pickup) {
    events.push({ time: pickup.iso, ...placeOf(text(reply, 'Origin')), description: 'PICKED UP', stage: 'accepted', stage_source: 'carrier_map' });
  }
  if (!code && !events.length) throw new NoHistoryError(PROVIDER, 'Polaris lists the shipment without a status', { reason: 'listed' });

  // The scheduled delivery window's days, as the service dates them, until the freight is delivered.
  const from = instant(reply, 'Deliver_by')?.iso.slice(0, 10) ?? null;
  const to = instant(reply, 'Deliver_by_end')?.iso.slice(0, 10) ?? null;
  const last = to && (!from || to >= from) ? to : from;
  const estimate = !delivered && last ? { expected_delivery: last, ...(from && from < last ? { expected_delivery_from: from } : {}) } : { expected_delivery: null };

  const signer = delivered ? text(reply, 'POD_signed_by') : '';
  const wording = code ? polarisWording(code) : events[0]!.description!;
  const newest = events[0];
  return {
    status: stage ? languageStageStatus(stage) : 'unknown',
    ...(stage ? { current_stage: stage, current_stage_source: staged.source } : {}),
    last_status_text: wording,
    ...(code ? { provider_code: code } : {}),
    last_update: newest?.time ?? null,
    ...estimate,
    delivered_at: delivered && delivery ? delivery.iso : null,
    ...(destination && !events.some((event) => event.location === destination) ? { receiver_address: destination } : {}),
    ...(/\p{L}/u.test(signer) ? { signed_by: signer } : {}),
    weight_kg: weightKg(text(reply, 'Weight_LBS', 16)),
    ...(events.length ? {} : { summary_only: true }),
    events,
  };
}
