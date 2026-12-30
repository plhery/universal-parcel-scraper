import { DateTime } from 'luxon';
import { IndeterminateError, InvalidInputError, NotFoundError, SchemaError } from '../../core/errors/index.js';
import { CLOCK_SKEW_MS } from '../../core/result/due.js';
import type { CarrierResult } from '../../core/result/index.js';
import { plannedEvent, plannedEvents } from '../../core/result/planned.js';
import { windowEstimate, type WindowEstimate } from '../../core/result/window.js';
import type { Stage } from '../../core/status/index.js';
import { explicitOffsetTime } from '../../core/time/index.js';
import { clean } from '../../core/transport/index.js';
import { isRecord } from '../../core/types.js';
import { dhlEcommercePlStatus, returnOnItsWay, statusForStage } from './status.js';

const PROVIDER = 'DHL eCommerce Poland';
const ZONE = 'Europe/Warsaw';
const MAX_NUMBER = 1_000_000;
/** The status of a parcel its recipient sent to another address or point. */
const REDIRECT = 'TT_PRZEKIERUJ';
/** The statuses the portal shows no delivery day for (`isHiddenStatus` in its script), though the reply can still give one. */
const DAY_HIDDEN: readonly string[] = ['TT_DWP', 'TT_DWP_INT', 'TT_MAG', 'TT_MAG_INT', 'TT_DWP_PUNKT', REDIRECT];
/** Stages that end a parcel's journey; no delivery is planned after them. */
const FINAL: readonly Stage[] = ['delivered', 'returned'];
// Who signed for a delivery, in the sentence before DHL's thanks.
const SIGNATURE = /\brecipient['’]s signature:\s*([^\s.].*?)[\s.]*\bThank(?:s| you) for choosing DHL\b/i;

export interface DhlEcommercePlChallenge { algorithm: 'SHA-256'; challenge: string; salt: string; signature: string; maxnumber: number }

/**
 * What the portal's form takes: a waybill, a parcel licence plate or an order
 * reference. `AD` numbers are Allegro Delivery's and the portal sends their
 * owner to Allegro.
 */
export function normalizeDhlEcommercePlNumber(raw: string): string {
  const number = raw.trim().toUpperCase().replace(/[\s.-]/g, '');
  if (!/^(?=.*\d)[A-Z0-9]{11,34}$/.test(number)) {
    throw new InvalidInputError(PROVIDER, 'DHL eCommerce Poland tracking requires a number of 11 to 34 letters and digits');
  }
  if (number.startsWith('AD')) throw allegroDelivery();
  return number;
}

/** Another carrier's number, refused with the reason `other_carrier` rather than as a wrong number. */
function allegroDelivery(): InvalidInputError {
  return new InvalidInputError(PROVIDER, 'This number belongs to Allegro Delivery, which Allegro tracks', { reason: 'other_carrier' });
}

/** The proof of work the page receives before a lookup; only the published SHA-256 form is solved. */
export function parseDhlEcommercePlChallenge(payload: unknown): DhlEcommercePlChallenge {
  if (!isRecord(payload) || payload.algorithm !== 'SHA-256'
    || typeof payload.challenge !== 'string' || !/^[0-9a-f]{64}$/.test(payload.challenge)
    || typeof payload.salt !== 'string' || !/^[0-9a-f]{8,128}(?:\?[\w=&.-]{1,160})?$/.test(payload.salt)
    || typeof payload.signature !== 'string' || !/^[0-9a-f]{16,128}$/.test(payload.signature)
    || !Number.isInteger(payload.maxnumber) || (payload.maxnumber as number) < 1 || (payload.maxnumber as number) > MAX_NUMBER) {
    throw new SchemaError(PROVIDER, 'DHL eCommerce Poland returned an invalid request challenge');
  }
  return { algorithm: 'SHA-256', challenge: payload.challenge, salt: payload.salt, signature: payload.signature, maxnumber: payload.maxnumber as number };
}

/** A 422 that names the submitted number is the portal refusing its format; any other says nothing about the parcel. */
export function parseDhlEcommercePlRejection(payload: unknown): never {
  if (isRecord(payload) && payload.code === 422 && isRecord(payload.errors) && Array.isArray(payload.errors.number1)) {
    throw new InvalidInputError(PROVIDER, 'DHL eCommerce Poland does not accept this tracking number', { reason: 'wrong_number' });
  }
  throw new IndeterminateError(PROVIDER, 'DHL eCommerce Poland returned an inconclusive tracking error');
}

function instant(value: unknown): { iso: string; day: string; polish: string } | undefined {
  const time = typeof value === 'string' && /^\d{4}-\d{2}-\d{2}T/.test(value) ? explicitOffsetTime(value) : null;
  const polish = time ? DateTime.fromMillis(time.timestamp, { zone: ZONE }) : null;
  return time && polish ? { iso: time.iso, day: polish.toISODate()!, polish: polish.toISO({ suppressMilliseconds: true })! } : undefined;
}

/**
 * The planned delivery: the portal's hours, `planOfDeliveryFromUtc` to `planOfDeliveryToUtc`, as
 * instants on the Polish clock, whose day is the one the portal shows. Without both, the day of
 * the start, else of `deliveryDateUtc`.
 */
function planned(shipment: Record<string, unknown>): WindowEstimate {
  const [from, to] = [instant(shipment.planOfDeliveryFromUtc), instant(shipment.planOfDeliveryToUtc)];
  if (from && to) return windowEstimate(from.polish, to.polish);
  return { expected_delivery: from?.day ?? instant(shipment.deliveryDateUtc)?.day ?? null };
}

/**
 * The latest day gone by that the answer gives a parcel DHL holds without a scan: its posting, or the day it was to be
 * delivered or handed in by. Undefined while every day is still to come, or when the answer gives none.
 */
export function dhlEcommercePlBookedDay(payload: unknown, readAt = Date.now()): string | undefined {
  const entry: unknown = Array.isArray(payload) ? payload[0] : undefined;
  const shipment: unknown = isRecord(entry) && Array.isArray(entry.shipments) ? entry.shipments[0] : undefined;
  if (!isRecord(shipment)) return undefined;
  const today = DateTime.fromMillis(readAt, { zone: ZONE }).toISODate()!;
  return [shipment.dateOfPostingUtc, shipment.deliveryUpToUtc, shipment.planOfDeliveryFromUtc, shipment.deliveryDateUtc]
    .map((value) => instant(value)?.day).filter((day): day is string => day !== undefined && day <= today).sort().at(-1);
}

/** `language` words what the answer has no sentence for, and `readAt` is when it was read, in milliseconds. */
export function parseDhlEcommercePl(payload: unknown, rawNumber: string, language: 'en' | 'pl' = 'en', readAt = Date.now()): CarrierResult {
  const number = normalizeDhlEcommercePlNumber(rawNumber);
  if (!Array.isArray(payload)) throw new SchemaError(PROVIDER, 'DHL eCommerce Poland returned an invalid tracking response');
  const entry: unknown = payload[0];
  if (payload.length !== 1 || !isRecord(entry) || typeof entry.number !== 'string' || entry.number.toUpperCase() !== number
    || !Array.isArray(entry.shipments)) {
    throw new SchemaError(PROVIDER, 'DHL eCommerce Poland did not return the requested number');
  }
  if (entry.numberType === 'AllegroDelivery') throw allegroDelivery();
  if (!entry.shipments.length) {
    // The portal leaves the number type out when it knows nothing under the number.
    if (entry.numberType === undefined) throw new NotFoundError(PROVIDER);
    throw new IndeterminateError(PROVIDER, 'DHL eCommerce Poland returned no shipment for a number it recognizes');
  }
  // An order can hold several parcels and the answer does not say which one was asked for.
  if (entry.shipments.length > 1) throw new IndeterminateError(PROVIDER, 'DHL eCommerce Poland returned several shipments for one number');
  const shipment: unknown = entry.shipments[0];
  if (!isRecord(shipment) || typeof shipment.status !== 'string' || !/^[A-Z][A-Z0-9_]{0,39}$/.test(shipment.status)) {
    throw new SchemaError(PROVIDER, 'DHL eCommerce Poland returned an invalid shipment status');
  }
  // The sender is the name the portal shows; self-service links stay out of results.
  const sender = clean(shipment.sender, 200);
  // A redirect asked for before the posting can read `Route` for some hours: without a posting date nothing has moved.
  const timelineStep = shipment.status === REDIRECT && shipment.dateOfPostingUtc === null ? 'None' : shipment.timelineStep;
  const stated = dhlEcommercePlStatus(shipment.status, timelineStep, clean(shipment.title, 200) || clean(shipment.step, 200));
  // Only a receipt is timed, by the recipient or by the sender a return reached. The posting
  // date is a day, and no other status says when it was reached.
  const receipt = stated.stage && FINAL.includes(stated.stage) ? instant(shipment.receiptDateUtc)?.iso : undefined;
  // DHL can call a parcel returned a day before its sender gets it, with the planned time as the receipt.
  const ahead = receipt !== undefined && Date.parse(receipt) > readAt + CLOCK_SKEW_MS;
  const received = ahead ? undefined : receipt;
  const returning = ahead && stated.stage === 'returned';
  const goesBack = returning || shipment.timelineStep === 'ReturnToSender';
  const { description, stage } = returning ? returnOnItsWay(language) : stated;
  // The waybill, when the parcel's licence plate or the order was asked.
  const waybill = clean(shipment.shipmentNumber, 40);
  const signer = stage === 'delivered' ? SIGNATURE.exec(clean(shipment.description, 500))?.[1] : undefined;
  // Named, so that a universal provider's copy of the plan is no scan either.
  const plan = returning ? { written_ahead: [receipt],
    planned_events: plannedEvents([plannedEvent({ time: receipt, description: stated.description, stage: stated.stage })]) } : {};
  return {
    status: stage ? statusForStage(stage) : timelineStep === 'None' ? 'pending' : 'unknown',
    ...(stage ? { current_stage: stage, current_stage_source: 'carrier_map' } : {}),
    last_status_text: description,
    last_update: received ?? null,
    ...(goesBack || (stage && FINAL.includes(stage)) || DAY_HIDDEN.includes(shipment.status) ? { expected_delivery: null } : planned(shipment)),
    ...(received && stage === 'delivered' ? { delivered_at: received } : {}),
    ...(sender ? { sender_name: sender } : {}),
    ...(signer ? { signed_by: signer } : {}),
    ...(/^\d{11}$/.test(waybill) && waybill !== number ? { canonical_tracking_number: waybill } : {}),
    ...plan,
    summary_only: true,
    events: [],
  };
}
