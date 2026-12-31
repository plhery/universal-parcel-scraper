import { DateTime } from 'luxon';
import { isCttExpressTrackingNumber } from '../../core/detection/cttExpress.js';
import { isValidS10TrackingNumber } from '../../core/detection/s10.js';
import { IndeterminateError, InvalidInputError, SchemaError } from '../../core/errors/index.js';
import type { CarrierEvent, CarrierResult } from '../../core/result/index.js';
import { listsNewestFirst } from '../../core/result/order.js';
import { MAX_SHIPMENT_PARCELS } from '../../core/result/parcels.js';
import type { ClassifiedStatus, Stage } from '../../core/status/index.js';
import { returnLegStage } from '../../core/status/returnLeg.js';
import { calendarDay, explicitOffsetTime, isoTime } from '../../core/time/index.js';
import { clean } from '../../core/transport/text.js';
import { isRecord } from '../../core/types.js';
import { cttExpressCourierTown, cttExpressOrigin } from './centres.js';
import { classifyCttExpressStatus, PORTUGAL_LEG } from './status.js';

/** A reply that carries an error in place of the shipment. */
export class CttExpressErrorReply extends IndeterminateError {}
/** The reply of a tracker whose own token for the history service has lapsed or is missing. */
export class CttExpressTokenReply extends CttExpressErrorReply {}

export function normalizeCttExpressNumber(raw: string): string {
  const number = raw.replace(/[\s.-]/g, '');
  if (!isCttExpressTrackingNumber(number)) throw new InvalidInputError('CTT Express', 'CTT Express requires a Spanish shipment or single-package tracking number');
  return number;
}

type ScanClock = { time?: string; local_time?: string; provider_time_text?: string; time_zone?: string; time_zone_basis?: string };

function scanClock(value: unknown): ScanClock {
  const raw = clean(value, 64);
  if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,9})?(?:Z|[+-](?:[01]\d|2[0-3]):?[0-5]\d)$/.test(raw)) {
    const instant = explicitOffsetTime(raw);
    if (instant) return { time: instant.iso };
  }
  if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?$/.test(raw)) {
    const wall = DateTime.fromISO(raw, { zone: 'UTC' });
    if (wall.isValid) return { local_time: wall.toISO({ includeOffset: false, suppressMilliseconds: true }) };
  }
  return raw ? { provider_time_text: raw } : {};
}

/**
 * Whether a scan's clock is one CTT Express took from CTT Portugal. CTT Portugal keeps whole seconds,
 * and CTT Express writes the steps it relays from it at that second, at most a few milliseconds past
 * it; it dates its own scans to the millisecond. So on a parcel from Portugal that CTT Express
 * delivers in Spain, its own round and delivery are told from CTT Portugal's.
 */
function relayedFromCttPortugal(clock: ScanClock): boolean {
  return clock.time !== undefined && Date.parse(clock.time) % 1000 < 10;
}

/**
 * The delivery steps CTT Express relays from CTT Portugal on a parcel CTT Portugal delivers: out
 * for delivery, a failed attempt, the delivery and availability at a pickup point, and the scan at
 * its operations centre when CTT Express made none. CTT Express dates them at Lisbon's wall clock
 * with Madrid's offset: CTT Portugal's own rows of the same scans, with its offsets, are an hour
 * later to the second, in winter and in summer. Its own scans, before the hand-over or in Spain,
 * keep the instant it gives.
 */
function lisbonClock(clock: ScanClock): ScanClock {
  if (!clock.time) return clock;
  const local = DateTime.fromISO(clock.time).setZone('Europe/Madrid').toISO({ includeOffset: false, suppressMilliseconds: true });
  const time = local ? isoTime(local, 'Europe/Lisbon') : null;
  return local && time ? { local_time: local, time: time.iso, time_zone: 'Europe/Lisbon', time_zone_basis: 'carrier' } : clock;
}

// "Enviado" (1000), the scan at an operations centre. CTT Express makes its own before the hand-over, and relays CTT
// Portugal's on a parcel that reached CTT Portugal without one: only its whole second tells the two apart.
const HUB_SCAN = '1000';

// "En reparto", the start of a courier's round.
const ROUND_SCAN = '1500';
// The announcement of a parcel still abroad.
const ABROAD_SCAN = '3900';
// The scans before a parcel's first hub scan: its registration, the sender's drop-off and the pickup, or a failed one.
const BEFORE_HUBS = new Set(['0000', '0020', '0030', '0500', '0600']);

const INCIDENT = 'Incidencia en el reparto';
const INCIDENT_TYPE = /^[A-Z]?\d{1,4}_INCT$/;

/**
 * The reason of a delivery incident, as the official app shows it: the text CTT Express has for the
 * incident's type. One it leaves unfinished ("…") is left out.
 */
function incidentReason(detail: unknown): string {
  if (!isRecord(detail) || !INCIDENT_TYPE.test(clean(detail.incident_type_code, 16))) return '';
  const reason = clean(detail.incident_type_desc, 200) || clean(detail.incident_type_name, 200);
  return reason.length > 120 || /…|\.{2,}$/.test(reason) ? '' : reason.replace(/\.$/, '');
}

/** What a scan's detail says beside its label: the reason, unless `incidentReason` reads it, and the note of the delivery. */
function scanNotes(detail: unknown, label: string): string {
  if (!isRecord(detail)) return '';
  const read = label === INCIDENT && INCIDENT_TYPE.test(clean(detail.incident_type_code, 16));
  const notes = new Set([read ? '' : detail.incident_type_desc, detail.delivery_comments].map((note) => clean(note, 300))
    .filter((note) => /\p{L}/u.test(note) && note.toLowerCase() !== label.toLowerCase()));
  return [...notes].join('. ');
}

/** A scan's wording without the notes and the reason its detail gives, as earlier releases stored it. */
export function cttExpressUnreasoned(description: string): string {
  return description.startsWith(`${INCIDENT}: `) ? INCIDENT : description.replace(/ \([^()]*\)$/, '');
}

/** The recipient's address in a customer service case: the street, then the postcode and the town, which its second line holds. */
function caseAddress(detail: Record<string, unknown>): string {
  const street = clean(detail.recipient_address, 200);
  const town = [clean(detail.recipient_postal_code, 16), clean(detail.recipient_address_2, 120)].filter(Boolean).join(' ');
  return /\p{L}/u.test(street) ? [street, town].filter(Boolean).join('\n') : '';
}

/** The street and town the parcel goes to. The contact's phone is not read. */
function deliveryAddress(contact: unknown): string {
  if (!isRecord(contact)) return '';
  return [contact.street, contact.town_name].map((part) => clean(part, 200)).filter(Boolean).join(', ');
}

/** The label codes of a shipment's packages, when its reference names more than one: the reply holds the scans of the first alone. */
export function cttExpressPackages(payload: unknown, reference: string): string[] {
  const data = isRecord(payload) ? payload.data : undefined;
  const count = isRecord(data) && data.shipping_code === reference && reference.length === 22 ? data.item_count : undefined;
  return typeof count === 'number' && Number.isInteger(count) && count > 1 && count <= MAX_SHIPMENT_PARCELS
    ? Array.from({ length: count }, (_, index) => `${reference}${String(index + 1).padStart(3, '0')}`) : [];
}

export function parseCttExpress(payload: unknown, number: string): CarrierResult {
  return parseCttExpressCode(payload, normalizeCttExpressNumber(number));
}

/** Reads the reply for a shipment reference, or for a package code `cttExpressPackages` gave. */
export function parseCttExpressCode(payload: unknown, requested: string): CarrierResult {
  if (!isRecord(payload)) throw new SchemaError('CTT Express');
  // CTT's tracker answers one of these for every shipment while its own credential for the
  // history service has lapsed or is missing, in spells of up to an hour or so: the tracker is
  // unavailable, not the shipment. No error signature has established a reliable parcel-negative response.
  if (payload.error != null) {
    const error = payload.error;
    const text = isRecord(error) ? error.errorDescription ?? error.message : error;
    if (text === 'Invalid token.' || text === 'JWT Token is required.') {
      const named = text === 'Invalid token.' ? 'invalid token' : 'missing token';
      throw new CttExpressTokenReply('CTT Express', `CTT Express returned an inconclusive tracking response (${named})`, { reason: 'carrier_unavailable' });
    }
    throw new CttExpressErrorReply('CTT Express', 'CTT Express returned an inconclusive tracking response (carrier error)', { reason: 'carrier_error' });
  }
  const data = payload.data;
  if (!isRecord(data) || data.shipping_code !== requested || !isRecord(data.shipping_history)) {
    throw new SchemaError('CTT Express', 'CTT Express returned a different or incomplete shipment');
  }
  const history = data.shipping_history;
  if (!Array.isArray(history.events) || history.events.length > 500) throw new SchemaError('CTT Express');
  if (!history.events.length) throw new IndeterminateError('CTT Express', 'CTT Express returned no tracking scans');
  // The public response contains one package's history. Shipment completion
  // cannot be inferred from one delivered package of a multi-piece shipment, so
  // a shipment reference needs a single piece, and one of several is read through
  // its packages' codes; a package code's history is the history of the package it
  // names, whatever the shipment's count.
  // Official label specification: 22 shipment digits + 3 parcel-counter digits.
  const packageAsked = requested.length === 25;
  const count = data.item_count;
  if (count !== 1 && !(packageAsked && typeof count === 'number' && Number.isInteger(count) && count > 1 && count <= 999)) {
    throw new IndeterminateError('CTT Express', 'CTT Express did not return a single-piece shipment');
  }
  const packageCode = packageAsked ? requested : `${requested}001`;
  if (history.item_code !== packageCode) throw new SchemaError('CTT Express', 'CTT Express returned a different package');
  // A parcel that entered from another postal network keeps its first number.
  // CTT Portugal tracks its own numbers, which also name its leg of the parcel.
  const prime = clean(data.prime_shipping_code, 32);
  const postal = isValidS10TrackingNumber(prime);
  const portugal = postal && prime.endsWith('PT');
  const events: CarrierEvent[] = [];
  const statuses = new Map<CarrierEvent, ClassifiedStatus>();
  const deliveryNotes = new Map<CarrierEvent, string>();
  const rows: unknown[] = history.events;
  const ownHubScan = rows.some((row) => isRecord(row) && row.code === HUB_SCAN && !relayedFromCttPortugal(scanClock(row.event_date)));
  let recipient = '', address = '';
  // Preserve duplicates until their chronological leg is known so an earlier
  // return start is not lost.
  for (const row of rows) {
    // Customer service cases (a new date or address) are not scans, but name the recipient and their address, the
    // newest case last. The phones and the e-mail beside them are not read.
    if (isRecord(row) && row.type === 'MANAGEMENTS' && clean(row.source, 64) === 'CASE_V1') {
      if (isRecord(row.detail)) {
        // Some have their e-mail and address typed behind the name.
        recipient = clean(row.detail.recipient_name, 120).replace(/\s*\S+@.*/, '') || recipient;
        address = caseAddress(row.detail) || address;
      }
      continue;
    }
    if (!isRecord(row) || row.type !== 'STATUS' || !['ITEM_STATUS_V2', 'ITEM_STATUS_CHANGE_V1'].includes(clean(row.source, 64))) {
      throw new SchemaError('CTT Express', 'CTT Express returned an unsupported scan source');
    }
    const code = clean(row.code, 16);
    const description = clean(row.description, 500);
    if (!/^\d{4}$/.test(code) || !description) throw new SchemaError('CTT Express', 'CTT Express returned an incomplete scan');
    const given = scanClock(row.event_date);
    const clock = portugal && (PORTUGAL_LEG.has(code) || (code === HUB_SCAN && !ownHubScan)) && relayedFromCttPortugal(given) ? lisbonClock(given) : given;
    const reason = code === '1600' && description === INCIDENT ? incidentReason(row.detail) : '';
    const notes = scanNotes(row.detail, description);
    const mapped = classifyCttExpressStatus(code, isRecord(row.detail) ? clean(row.detail.incident_type_code, 16) : '', `: ${reason}`);
    // A round starts at the centre its courier's code names. The door of an attempt or a delivery can be far from it.
    const town = code === ROUND_SCAN && isRecord(row.detail) ? cttExpressCourierTown(clean(row.detail.event_courier_code, 16)) : undefined;
    const event: CarrierEvent = { provider_code: code, description: `${description}${reason && `: ${reason}`}${notes && ` (${notes})`}`,
      ...clock, ...(mapped ? { stage: mapped.stage } : {}), ...(town ? { location: town } : {}) };
    if (mapped) statuses.set(event, mapped);
    const note = isRecord(row.detail) ? clean(row.detail.delivery_comments, 300) : '';
    if (/\p{L}/u.test(note)) deliveryNotes.set(event, note);
    events.push(event);
  }
  if (!events.length) throw new IndeterminateError('CTT Express', 'CTT Express returned no tracking scans');
  // The feed lists scans oldest first unless its clocks say otherwise; newest provider positions win equal-clock ties.
  if (listsNewestFirst(events) !== true) events.reverse();
  // An unresolved newest scan must not yield to an older instant.
  if (events.every((event) => event.time)) events.sort((a, b) => Date.parse(b.time!) - Date.parse(a.time!));
  // The first hub scan is at the agency the number names, unless the parcel comes from abroad, whose first is the customs
  // centre's, or CTT Portugal made that scan. The pickup before it is at the sender's door.
  const firstMove = events.filter(({ provider_code: code }) => !BEFORE_HUBS.has(code ?? '')).at(-1);
  const origin = events.some(({ provider_code: code }) => code === ABROAD_SCAN) ? undefined : cttExpressOrigin(requested);
  if (origin && firstMove?.provider_code === HUB_SCAN && !(portugal && relayedFromCttPortugal(firstMove))) firstMove.location = origin;
  // 2500 explicitly starts delivery back to the sender. Apply that evidence
  // chronologically, using the provider's order whenever a clock is unresolved.
  // Movement on that leg is the return under way; only its completed delivery is returned.
  let returning = false;
  for (const event of [...events].reverse()) {
    if (event.provider_code === '2500') returning = true;
    if (!returning) continue;
    event.provider_leg = 'return';
    if (event.stage) event.stage = returnLegStage(event.stage as Stage);
  }
  const seen = new Set<string>();
  const unique = events.filter(event => {
    const key = JSON.stringify(event);
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
  const latest = unique[0]!;
  const mapped = statuses.get(latest);
  // On the way back, the scan says the return is under way or done, not what its own code says of a parcel going out.
  const back = latest.stage !== mapped?.stage;
  // A rescheduled delivery day replaces the committed one.
  const rescheduled = clean(data.new_delivery_date, 32);
  const eta = rescheduled || clean(data.committed_delivery_datetime, 32);
  const date = /^(\d{4})-(\d{2})-(\d{2})$/.exec(eta);
  const validEta = date && calendarDay(Number(date[1]), Number(date[2]), Number(date[3]));
  const latestDay = latest.time ? DateTime.fromISO(latest.time, { setZone: true }).toISODate()
    : typeof latest.local_time === 'string' ? latest.local_time.slice(0, 10) : null;
  const heldForDocuments = history.events.some((row) => isRecord(row) && isRecord(row.detail) && row.detail.incident_type_code === '21_INCT');
  const active = mapped && latest.provider_code !== '1600' && ['pending', 'in_transit', 'out_for_delivery'].includes(mapped.status) && mapped.stage !== 'ready_for_pickup';
  // The widget uses the committed date as a calendar estimate. Old estimates
  // persist after incidents/returns; do not present those as a current promise.
  const expected = active && latest.provider_leg !== 'return' && !heldForDocuments && validEta && latestDay && validEta >= latestDay ? validEta : null;
  // The weight measured in the network, else the one the sender declared.
  const weight = [data.final_weight, data.declared_weight]
    .find((value): value is number => typeof value === 'number' && Number.isFinite(value) && value > 0 && value <= 100_000);
  // Most parcels have no case and no contact: `destin_name`, the town they go to, is always there, on
  // some with CTT's own ending after an underscore.
  address ||= deliveryAddress(data.destin_contact_info) || clean(data.destin_name, 120).replace(/\s*_.*$/, '');
  const note = mapped?.status === 'delivered' && !back ? deliveryNotes.get(latest) : undefined;
  return { status: back ? 'exception' : mapped?.status ?? 'unknown', ...(latest.stage ? { current_stage: latest.stage } : {}),
    last_status_text: latest.description, last_update: latest.time ?? null, last_update_local: latest.local_time ?? null,
    expected_delivery: expected, ...(mapped?.status === 'delivered' && !back && latest.time ? { delivered_at: latest.time } : {}),
    ...(recipient ? { receiver_name: recipient } : {}),
    ...(address ? { receiver_address: address } : {}),
    ...(note ? { delivery_note: note } : {}),
    ...(weight !== undefined ? { weight_kg: weight } : {}),
    ...(postal ? { international_tracking_number: prime } : {}),
    ...(portugal ? { delivery_carrier: 'ctt', delivery_tracking_number: prime } : {}),
    events: unique.slice(0, 100) };
}
