/**
 * Trailer Bridge's QuickTrack. The page at quicktrack.trailerbridge.com posts the reference in the address to
 * `DB/Submit`, as `inputKind` (0 for the last eight characters of a VIN, 1 for a booking number, 2 for an
 * equipment number) and `value`. The reply is one object: the shipment's status (`status1`) and the page's
 * message for it (`pDFMessage1`), its VIN, booking and equipment numbers, voyage, sailing and arrival ports and
 * estimated arrival date, or an `errorMessage` that the page shows instead. An unknown reference gets
 * "Shipping status not found.".
 *
 * The reply holds the shipment's current status only, without a time.
 */
import { IndeterminateError, InvalidInputError, NoHistoryError, NotFoundError, SchemaError, TransportError } from '../../core/errors/index.js';
import type { CarrierResult } from '../../core/result/index.js';
import { classifyWording, languageStageStatus } from '../../core/status/index.js';
import type { CarrierStatusMap } from '../../core/status/statusMap.js';
import { calendarDay } from '../../core/time/index.js';
import { clean } from '../../core/transport/text.js';
import { isRecord } from '../../core/types.js';

export const PROVIDER = 'Trailer Bridge';
export const TRAILER_BRIDGE_MAX_BYTES = 64 * 1024;
/** QuickTrack's kinds of reference. */
export const BOOKING = 1;
export const EQUIPMENT = 2;
export type ReferenceKind = typeof BOOKING | typeof EQUIPMENT;

// Trailer Bridge publishes no layout: 4 to 20 letters, digits and hyphens, with a digit.
const NUMBER = /^(?=[A-Z-]*\d)[A-Z0-9][A-Z0-9-]{3,19}$/;
// QuickTrack reads a booking number as a 32-bit integer and refuses a larger one.
const BOOKING_NUMBER = /^\d{1,10}$/;
const MAX_BOOKING = 2_147_483_647;
const UNKNOWN = 'Shipping status not found.';
// "12/18/2026", "2026-12-18" or either with a time of day after it.
const US_DAY = /^(\d{1,2})\/(\d{1,2})\/(\d{4})(?:\s.*)?$/;
const ISO_DAY = /^(\d{4})-(\d{2})-(\d{2})(?:[T\s].*)?$/;

/** The status is free text without codes: the shared rules stage it. */
export const statusMap: CarrierStatusMap = { stage: () => undefined, gaps: [] };

const text = (value: unknown, max: number) => (typeof value === 'string' ? clean(value, max) : '');
const reference = (value: string) => value.toUpperCase().replace(/[^A-Z0-9]/gu, '');

/** A Trailer Bridge booking or equipment number, upper case and without spaces, as the page sends it. */
export function normalizeTrailerBridgeNumber(raw: string): string {
  const number = typeof raw === 'string' && raw.length <= 64 ? raw.toUpperCase().replace(/\s+/gu, '') : '';
  if (!NUMBER.test(number)) throw new InvalidInputError(PROVIDER, `${PROVIDER} numbers are 4 to 20 letters and digits`);
  return number;
}

/** The kinds of reference a number can be, in the order to ask them: a booking number is digits that fit QuickTrack's integer. */
export function referenceKinds(number: string): ReferenceKind[] {
  return BOOKING_NUMBER.test(number) && Number(number) > 0 && Number(number) <= MAX_BOOKING ? [BOOKING, EQUIPMENT] : [EQUIPMENT];
}

/** The estimated arrival day the page shows, as a calendar day, or null when it gives none or a form this reads not. */
function arrivalDay(value: string): string | null {
  const us = US_DAY.exec(value);
  if (us) return calendarDay(Number(us[3]), Number(us[1]), Number(us[2]));
  const iso = ISO_DAY.exec(value);
  return iso ? calendarDay(Number(iso[1]), Number(iso[2]), Number(iso[3])) : null;
}

/**
 * QuickTrack's reply for a reference of one kind: the shipment's status, staged by its wording, and its estimated
 * arrival day while it has not arrived. The VIN, the other references, the voyage and the ports are not kept.
 */
export function parseTrailerBridgeReply(body: string, raw: string, kind: ReferenceKind): CarrierResult {
  const number = normalizeTrailerBridgeNumber(raw);
  let reply: unknown;
  try {
    reply = JSON.parse(body.replace(/^\uFEFF/u, ''));
  } catch (cause) {
    if (/^\s*</u.test(body)) throw new TransportError(PROVIDER, `${PROVIDER} answered with a page instead of its lookup`, { cause });
    throw new SchemaError(PROVIDER, `${PROVIDER} returned a reply that is not JSON`, { cause });
  }
  if (!isRecord(reply) || typeof reply.errorMessage !== 'string' || typeof reply.status1 !== 'string') {
    throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid reply`);
  }
  const error = text(reply.errorMessage, 200);
  if (error === UNKNOWN) throw new NotFoundError(PROVIDER);
  // "Data access failed. Please contact the system administrator." and the like: QuickTrack could not answer.
  if (error) throw new IndeterminateError(PROVIDER, `${PROVIDER} refused the lookup`);
  const echoed = reference(text(kind === BOOKING ? reply.bookingNumber : reply.equipmentNumber, 64));
  const asked = kind === BOOKING ? String(Number(number)) : reference(number);
  if (echoed && (kind === BOOKING ? String(Number(echoed)) : echoed) !== asked) {
    throw new IndeterminateError(PROVIDER, `${PROVIDER} answered for another shipment`);
  }
  // The page shows the status in capitals, and a status that starts with "ARRIVED" as that word alone.
  const status = text(reply.status1, 200).toUpperCase();
  if (!status) throw new NoHistoryError(PROVIDER, `${PROVIDER} lists the shipment without a status`, { reason: 'listed' });
  const worded = classifyWording(status, 'in_transit');
  const staged = worded.source !== 'none';
  const estimate = text(reply.estimateArrivalDate, 40);
  const day = estimate ? arrivalDay(estimate) : null;
  const settled = (staged && ['delivered', 'ready_for_pickup', 'returned'].includes(worded.stage)) || status.startsWith('ARRIVED');
  return {
    status: staged ? languageStageStatus(worded.stage) : 'unknown',
    ...(staged ? { current_stage: worded.stage, current_stage_source: worded.source } : {}),
    last_status_text: status,
    last_update: null,
    expected_delivery: settled ? null : day,
    ...(estimate && !day && !settled ? { unread_estimates: ['estimateArrivalDate'] } : {}),
    summary_only: true,
    events: [],
  };
}
