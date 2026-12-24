/**
 * Global Express Logistics's tracker, `GET /api/track/<number>`. Its reply is `ok` and `parcel`: the number
 * (`trackingNumber`), a status code and its label, the parcel's contacts and places, and its history, oldest
 * first, each a status code, a label, a courier's note, a place and an instant. A number it holds nothing for gets
 * HTTP 404 and a message naming the number.
 */
import { normalizeTrackingNumber } from '../../core/detection/index.js';
import { ChallengeError, IndeterminateError, InvalidInputError, NoHistoryError, NotFoundError, SchemaError } from '../../core/errors/index.js';
import { courierFields } from '../../core/result/courier.js';
import type { CarrierEvent, CarrierResult } from '../../core/result/index.js';
import { languageStageStatus, type Stage } from '../../core/status/index.js';
import { explicitOffsetTime } from '../../core/time/index.js';
import { clean } from '../../core/transport/text.js';
import { isRecord } from '../../core/types.js';
import { globalExpressStage } from './status.js';

export const PROVIDER = 'Global Express Logistics';
export const GLOBAL_EXPRESS_MAX_BYTES = 256 * 1024;
const MAX_EVENTS = 200;
const CHALLENGE = /captcha|cloudflare|access denied|request rejected|verify you are human/i;
const NUMBER = /^GEL(\d{4})(\d{6})$/;

/** A number in the form the tracker reads, `GEL-2026-000001`, from any spacing, hyphens or case. */
export function normalizeGlobalExpressNumber(raw: string): string {
  const compact = typeof raw === 'string' && raw.length <= 40 ? raw.replace(/[\s-]+/g, '').toUpperCase() : '';
  const match = NUMBER.exec(compact);
  if (!match) throw new InvalidInputError(PROVIDER, `${PROVIDER} numbers are GEL, a year and six digits`);
  return `GEL-${match[1]}-${match[2]}`;
}

function reply(text: string): Record<string, unknown> {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    if (CHALLENGE.test(text)) throw new ChallengeError(PROVIDER, `${PROVIDER} asked for a verification`);
    throw new SchemaError(PROVIDER, `${PROVIDER} returned a reply that is not JSON`);
  }
  if (!isRecord(parsed)) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid reply`);
  return parsed;
}

/** The tracker's answer to a number it does not hold: HTTP 404 with a message naming the number. */
export function parseGlobalExpressRefusal(text: string, raw: string): never {
  const asked = normalizeTrackingNumber(normalizeGlobalExpressNumber(raw));
  const body = reply(text);
  const message = clean(body.message, 300);
  if (/could not find a parcel/i.test(message) && normalizeTrackingNumber(message).includes(asked)) throw new NotFoundError(PROVIDER);
  throw new IndeterminateError(PROVIDER, `${PROVIDER} could not read the number`);
}

/**
 * A history row: its label, its place and its instant, staged by its code. The courier's note is free text that
 * can hold a telephone number, so it is not read.
 */
function scan(row: unknown): CarrierEvent | null {
  if (!isRecord(row)) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid history row`);
  const code = clean(row.status, 40);
  const description = clean(row.label, 120);
  if (!description) return null;
  const at = explicitOffsetTime(row.timestamp);
  if (!at) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid history time`);
  const location = clean(row.location, 120);
  const stage = globalExpressStage(code);
  return { time: at.iso, description, ...(location ? { location } : {}), ...(code ? { provider_code: code } : {}),
    ...(stage ? { stage, stage_source: 'carrier_map' } : {}) };
}

/** The parcel's history, newest first, staged by its status code, with where it goes, its courier and who took it. */
export function parseGlobalExpressReply(text: string, raw: string): CarrierResult {
  const asked = normalizeTrackingNumber(normalizeGlobalExpressNumber(raw));
  const body = reply(text);
  const parcel = body.parcel;
  if (!isRecord(parcel)) throw new SchemaError(PROVIDER, `${PROVIDER} returned no parcel`);
  if (normalizeTrackingNumber(clean(parcel.trackingNumber, 40)) !== asked) {
    throw new IndeterminateError(PROVIDER, `${PROVIDER} answered for another number`);
  }
  const history = parcel.history ?? [];
  if (!Array.isArray(history) || history.length > MAX_EVENTS) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid history`);
  const seen = new Set<string>();
  const events: CarrierEvent[] = [];
  for (const row of history) {
    const event = scan(row);
    if (!event) continue;
    const key = JSON.stringify([event.time, event.provider_code, event.description]);
    if (seen.has(key)) continue;
    seen.add(key);
    events.push(event);
  }
  // Newest first; the reply lists them oldest first, and its order breaks ties.
  events.reverse().sort((a, b) => Date.parse(b.time!) - Date.parse(a.time!));
  const code = clean(parcel.status, 40);
  const label = clean(parcel.statusLabel, 120);
  const stage = globalExpressStage(code) ?? (events.find((event) => event.stage)?.stage as Stage | undefined);
  if (!events.length && !stage) throw new NoHistoryError(PROVIDER, `${PROVIDER} lists the parcel without a history`, { reason: 'listed' });
  const latest = events[0];
  // The page's "Delivery", "Courier", and under "Delivery confirmed" its "Received by" and "Note".
  const address = clean(parcel.deliveryLocation, 200);
  const courier = stage && stage !== 'registered' && stage !== 'exception' ? { name: clean(parcel.driver, 120), phone: clean(parcel.driverPhone, 40) } : null;
  const confirmation = stage === 'delivered' && isRecord(parcel.confirmation) ? parcel.confirmation : {};
  const signer = clean(confirmation.receivedBy, 120);
  const note = clean(confirmation.note, 300);
  return {
    status: stage ? languageStageStatus(stage) : 'unknown',
    ...(stage ? { current_stage: stage, current_stage_source: 'carrier_map' } : {}),
    last_status_text: label || latest?.description || null,
    last_update: latest?.time ?? null,
    expected_delivery: null,
    ...(address ? { receiver_address: address } : {}),
    ...courierFields([courier]),
    ...(/\p{L}{2}/u.test(signer) ? { signed_by: signer } : {}),
    ...(note ? { delivery_note: note } : {}),
    events,
    ...(events.length ? {} : { summary_only: true }),
  };
}
