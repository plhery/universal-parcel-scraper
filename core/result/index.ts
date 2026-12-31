/**
 * The result every adapter and provider returns, and its normalization.
 *
 * What it is: the shape contract between the carrier package and the host
 * (status, stage, estimate, sender, recipient and pickup details, weight, and
 * the projected events). What it is not: it does not classify wording into stages or touch
 * the database; the host's sync does that after `normalizeCarrierResult`. It
 * reads only the few customs wordings that ask the recipient to act.
 * An event with no `stage` means "no explicit mapping" (see
 * ARCHITECTURE.md § Status model).
 */
import { isRecord, type JsonObject } from '../types.js';
import { CARRIER_CATALOG, STAGES } from '#catalog';
import { normalizeTrackingNumber } from '../detection/normalize.js';
import { USPS_ROUTING_BARCODE, uspsPackageIdentifier } from '../detection/usps.js';
import { endEstimate, isFinalStage } from './final.js';
import { deliveredToDoor, isPickupDeadline } from './pickup.js';
import { pickupHours, type PickupHours } from './pickupHours.js';
import { courierGone } from './courier.js';
import { namesEmail, withoutEmail } from './email.js';
import { tidyNames } from './names.js';
import { jAndTGermanyTowns } from './jAndTSites.js';
import { shownPlace, warehouseCode } from './noPlace.js';
import { isAddressProblem } from '../status/address.js';
import { isAppointmentNeeded } from '../status/appointment.js';
import { isRecipientAction, recipientAction, type RecipientAction } from '../status/action.js';
import { hiddenByFieldAlone } from '../status/private.js';
import { isReturnState, type ReturnState } from '../status/returnState.js';
import { withTieOrder } from './order.js';
import { waitingReason } from './waitingReason.js';
import { isEmptyDate, windowOpens, writtenWindow } from './window.js';
import { MAX_UNREAD_ESTIMATES, UNREAD_ESTIMATE_FIELD, unreadEstimateValue } from './unread.js';
import { plannedEvents, type PlannedEvent } from './planned.js';
import { withPlainWords } from './plainWords.js';

export type { DayHours, PickupHours } from './pickupHours.js';
export type { PlannedEvent } from './planned.js';

export type CarrierStatus =
  | 'pending'
  | 'in_transit'
  | 'out_for_delivery'
  | 'delivered'
  | 'exception'
  | 'unknown';

export interface CarrierEvent extends JsonObject {
  time?: string;
  /** The scan's wall clock, when the carrier does not say in which zone. */
  local_time?: string;
  /**
   * The zone a deduced `time` reads `local_time` in, and how it was chosen:
   * `place`, `neighbour`, `destination` or `carrier` (`dateLocalClocks` in `/places`).
   * A universal provider's copy that its adapter read on a zone, the provider stating
   * none, names it beside its instant; `label` keeps the provider's UTC label.
   */
  time_zone?: string;
  time_zone_basis?: string;
  location?: string;
  description?: string;
  /** The carrier's wording as it came, when the adapter moved part of it out, such as a town into `location`. */
  original_description?: string;
  stage?: string;
  /** Explicit map, wording rule, or unresolved fallback used by the adapter. */
  stage_source?: string;
  provider_code?: string;
  /**
   * The carrier a universal provider says reported the scan, by the name the provider gives it, or the catalog's
   * where the provider's key for the carrier says more than its name (`carrierIdFromName`).
   */
  reporting_carrier?: string;
  /**
   * Where the scan was read when not in the answer's own source: `UPU` on the rows its register of the posts' scans adds
   * to a post's truncated history (`joinPostalRegister`).
   */
  relayed_by?: string;
  /**
   * Where the carrier itself puts the scanning facility, when it says so. The
   * map uses it only where it agrees with the town in `location`.
   */
  point?: EventPoint;
  /** When the carrier's system wrote the scan, with that system's offset, where its reply says. */
  written_at?: string;
  /**
   * What the scan asks the recipient to do before the parcel can move on, in a customs wording
   * that says so explicitly (`recipientAction`) or a carrier code that does.
   */
  recipient_action?: RecipientAction;
  /**
   * The scan says that the carrier could not deliver because the address is wrong or incomplete, and it still holds
   * the parcel (`isAddressProblem`). Only `true`. Some carriers take the right address from the recipient, others from
   * the sender only.
   */
  address_problem?: true;
  /**
   * The scan says that the parcel waits until its recipient books a day for the delivery (`isAppointmentNeeded`). Only
   * `true`. Absent where the next round comes by itself, even if the carrier offers another day.
   */
  appointment_needed?: true;
  /**
   * The scan's place among the answer's scans at its instant, from the oldest: the carrier's
   * own order of scans it dates alike (`withTieOrder`).
   */
  tie_order?: number;
  /**
   * The scan is a position the carrier's system posts on a timer while the parcel rides a vehicle, such as SF
   * Express's truck near a named city every four hours (310), not a handling of the parcel: a steady rhythm among
   * such scans is the carrier's schedule. Only `true`; adapters set it from a carrier code that says so.
   */
  timed_position?: true;
  /**
   * What the scan says of a return to the sender: `under_way` from the first scan on which the carrier takes the parcel
   * back, `called_off` when it no longer does (`returnState`). Absent on a refusal, a missed delivery or a return
   * somebody only asked for, and on a scan that is `returned`: the sender has the parcel.
   */
  return_state?: ReturnState;
}

export interface EventPoint extends JsonObject {
  latitude: number;
  longitude: number;
}

/**
 * The import charges the carrier lists for the parcel, in `currency`. The
 * amounts are in its major unit, such as 34.41 for €34.41.
 */
export interface ImportCharges extends JsonObject {
  /** ISO 4217 code of the amounts. */
  currency: string;
  /** Customs duty and import VAT together, which the carrier collects for the customs authority; its own fee too when it names one sum only. */
  customs?: number;
  /** The carrier's own fee for clearing the parcel, as charged on delivery. */
  carrier_fee?: number;
  /** That fee when the charges are paid online before delivery, while the carrier still takes payment online. */
  carrier_fee_online?: number;
  /** Whether the charges are paid, when the carrier says. */
  paid?: boolean;
  /** The carrier's own code for where the payment stands. */
  status_code?: string;
  /** The carrier's page where the recipient pays the charges still owed, as its answer links it. It can name the parcel. */
  payment_url?: string;
}

export interface CarrierResult extends JsonObject {
  status?: CarrierStatus;
  current_stage?: string;
  /** How the adapter chose current_stage, when it records that decision. */
  current_stage_source?: string;
  last_status_text?: string | null;
  /** The carrier's own code for the current status, when a summary has no scan to carry it. */
  provider_code?: string;
  /** Whether the parcel goes back to its sender (`CarrierEvent.return_state`), when a summary has no scan to carry it. */
  return_state?: ReturnState;
  /**
   * Why the parcel waits and what happens next, in the sentence the carrier gives beside its scans: "The address is
   * incomplete. We'll try to find it. If we can't, it goes back to the sender." Only on a problem, at customs or after
   * a missed delivery. It can name the recipient or their address: a host shows it to the parcel's owner only.
   */
  waiting_reason?: string | null;
  last_update?: string | null;
  expected_delivery?: string | null;
  expected_delivery_from?: string | null;
  /**
   * The carrier states that its earlier delivery estimate no longer holds and gives none in its
   * place: a caller that keeps an estimate across answers without one drops it. Absent says
   * nothing, as an answer without an estimate says nothing about an earlier one.
   */
  expected_delivery_withdrawn?: true;
  /**
   * Who sent the parcel. Null when the name the carrier gives is not its sender, as the account
   * a return goes back to: a name an earlier answer gave no longer stands. Absent says nothing.
   */
  sender_name?: string | null;
  /** Who the parcel is addressed to, as the carrier shows the name, masked or not. */
  receiver_name?: string | null;
  /**
   * Where the parcel is addressed, as the carrier shows it: the street on the first line, then
   * the postcode and town, or only the town or postcode when the carrier gives no more.
   */
  receiver_address?: string | null;
  /** Who signed for or took the parcel at its delivery, as the carrier names them. */
  signed_by?: string | null;
  /** The code that releases the parcel at a locker or pickup point, as the carrier gives it to the recipient. */
  pickup_code?: string | null;
  /**
   * The person on the round with the parcel, as the carrier names them: on the newest scan that names one,
   * never a company. Left out once the parcel goes back or its scans show it has moved on since the round,
   * unless its words name them in a way `hasPrivateDeliveryDetails` doesn't find. So is their telephone.
   */
  courier_name?: string | null;
  /** The telephone the carrier gives to reach that person, as it writes it. */
  courier_phone?: string | null;
  /**
   * Where the parcel was left or shall be left, or what the recipient asked for its delivery, in the
   * carrier's words: a safe place, a neighbour, an instruction to the courier. Who took it is `signed_by`.
   */
  delivery_note?: string | null;
  /**
   * The point the parcel waits at for collection: its name, then its address on
   * the following lines. On a delivered parcel, the point it was collected from;
   * a parcel brought to the door has none.
   */
  pickup_point?: string | null;
  /**
   * Until when a waiting parcel can be collected, as the carrier states it: the last day
   * (`2026-11-04`) or the moment with its offset. Only while the parcel waits to be collected.
   */
  pickup_deadline?: string | null;
  /** When that point is open, as the carrier states it for this very point. Only while the parcel waits there. */
  pickup_hours?: PickupHours | null;
  delivered_at?: string | null;
  /** The carrier hands the parcel over against a signature only: somebody has to be there. Only `true`; absent says nothing. */
  signature_required?: true;
  weight_kg?: number | null;
  dimensions_text?: string | null;
  /** The carrier's own name for the shipping service the parcel travels under, as its page shows it. */
  service_name?: string;
  /** The company that brings the parcel to the carrier, as the carrier names it: USPS's "Shipping Partner". */
  shipping_partner?: string;
  /** The duties, taxes and fees the carrier lists for importing the parcel. */
  import_charges?: ImportCharges;
  /** A declared delivery partner, still subject to direct identity/progress confirmation. */
  delivery_carrier?: string;
  /**
   * Set when no field of the record names `delivery_carrier`: the scans copied from it do. Without a
   * `delivery_tracking_number`, that carrier's number for the parcel is unknown.
   */
  delivery_carrier_source?: 'scans';
  destination_country?: string;
  /** Preserve provider country labels when no verified ISO mapping is available. */
  destination_country_name?: string;
  delivery_tracking_number?: string;
  canonical_tracking_number?: string;
  international_tracking_number?: string;
  /**
   * The carrier's number for the whole shipment its answer reads, whichever of the shipment's numbers was asked:
   * a consignment, master or lead number. With `piece_numbers`, it tells two numbers of one parcel (a shipment of
   * one box and its box) from two parcels of one shipment.
   */
  shipment_number?: string;
  /**
   * The numbers of every parcel (box, piece) of that shipment, as the carrier's answer lists them, the asked one
   * among them when it is a parcel's. Left out when the answer may list another shipment's parcels or only some.
   */
  piece_numbers?: string[];
  timezone?: string;
  /** An identity-bound current status without a scan history. */
  summary_only?: boolean;
  /** The carrier returned only part of a longer scan history, such as its newest scans. */
  history_truncated?: boolean;
  /**
   * The clocks of rows the carrier holds back as written ahead of them, which a provider
   * relaying them shows as scans: an instant with its offset, or a wall clock.
   */
  written_ahead?: string[];
  /**
   * The steps the carrier wrote before they happen and that the scans leave out, in its own words,
   * the earliest first. A step held back as written ahead stands at its clock in `written_ahead`.
   * They are no scans: they set no stage, status or estimate.
   */
  planned_events?: PlannedEvent[];
  /**
   * The fields of the carrier's reply that hold a delivery estimate or slot the adapter does
   * not read yet, by their path in the reply: a capture of this reply would teach it their shape.
   */
  unread_estimates?: string[];
  /**
   * The values of the fields `unread_estimates` names that are a number, a boolean or text of up to
   * 64 characters, by the same path: a countdown's minutes or stops at this check. A field holding
   * a list or a record is named only.
   */
  unread_estimate_values?: Record<string, string | number | boolean>;
  events?: CarrierEvent[];
}

// A clock of a row written ahead: a date and a time of day, with or without seconds and an offset.
const WRITTEN_AHEAD_CLOCK = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d{1,3})?)?(?:Z|[+-]\d{2}:\d{2})?$/;
const MAX_WRITTEN_AHEAD = 200;

const STATUSES = new Set<CarrierStatus>([
  'pending',
  'in_transit',
  'out_for_delivery',
  'delivered',
  'exception',
  'unknown',
]);
const CURRENT_STAGES = new Set<string>(STAGES);
const OPTIONAL_TEXT_FIELDS = [
  'current_stage_source',
  'last_status_text',
  'provider_code',
  'waiting_reason',
  'last_update',
  'expected_delivery',
  'expected_delivery_from',
  'sender_name',
  'receiver_name',
  'receiver_address',
  'signed_by',
  'pickup_code',
  'courier_name',
  'courier_phone',
  'delivery_note',
  'pickup_point',
  'delivered_at',
  'dimensions_text',
  'canonical_tracking_number',
  'international_tracking_number',
  'timezone',
] as const;
const EVENT_TEXT_FIELDS = ['time', 'location', 'description', 'original_description', 'stage', 'stage_source'] as const;
const NUMBER_FIELDS = ['delivery_tracking_number', 'canonical_tracking_number', 'international_tracking_number'] as const;

/** A carrier's coordinates for a scan, or null when they are not a usable point. */
export function eventPoint(latitude: unknown, longitude: unknown): EventPoint | null {
  const number = (value: unknown) => typeof value === 'string' && value.trim() ? Number(value) : value;
  const lat = number(latitude);
  const lon = number(longitude);
  if (typeof lat !== 'number' || typeof lon !== 'number' || !Number.isFinite(lat) || !Number.isFinite(lon)) return null;
  // 0,0 is a missing value, not a scan in the Gulf of Guinea.
  if (Math.abs(lat) > 90 || Math.abs(lon) > 180 || (lat === 0 && lon === 0)) return null;
  // Four decimals is about ten metres: a building, not a desk.
  return { latitude: Math.round(lat * 1e4) / 1e4, longitude: Math.round(lon * 1e4) / 1e4 };
}

const AMOUNTS = ['customs', 'carrier_fee', 'carrier_fee_online'] as const;

/** The import charges an adapter states, without the members that are not valid; none without a currency or anything it says. */
function importCharges(value: unknown): ImportCharges | undefined {
  if (!isRecord(value) || typeof value.currency !== 'string' || !/^[A-Z]{3}$/.test(value.currency)) return undefined;
  const charges: ImportCharges = { currency: value.currency };
  for (const field of AMOUNTS) {
    const amount = value[field];
    if (typeof amount === 'number' && Number.isFinite(amount) && amount >= 0) charges[field] = amount;
  }
  if (typeof value.paid === 'boolean') charges.paid = value.paid;
  if (typeof value.status_code === 'string' && value.status_code.trim() && value.status_code.length <= 60) charges.status_code = value.status_code;
  if (charges.paid !== true && typeof value.payment_url === 'string' && value.payment_url.length <= 500
    && /^https:\/\/[a-z0-9.-]+\/[^\s<>"]*$/i.test(value.payment_url)) charges.payment_url = value.payment_url;
  return Object.keys(charges).length > 1 ? charges : undefined;
}

const SHIPMENT_NUMBER = /^[A-Z0-9]{4,40}$/;
const MAX_PIECE_NUMBERS = 100;

function shipmentNumber(value: unknown): string | null {
  return typeof value === 'string' && SHIPMENT_NUMBER.test(value) ? value : null;
}

/** A shipment's parcel numbers, each once; none when one is not a number or there are too many to be one shipment's. */
function pieceNumbers(value: unknown): string[] | null {
  if (!Array.isArray(value) || value.length === 0 || value.length > MAX_PIECE_NUMBERS) return null;
  const numbers = value.map(shipmentNumber);
  return numbers.every((number): number is string => number !== null) ? [...new Set(numbers)] : null;
}

export function normalizeCarrierResult(value: unknown): CarrierResult {
  if (!isRecord(value)) throw new TypeError('The carrier adapter returned an invalid response');
  const normalized: CarrierResult = withPlainWords(value);
  normalized.status = typeof value.status === 'string' && STATUSES.has(value.status as CarrierStatus)
    ? value.status as CarrierStatus
    : 'unknown';
  if (value.current_stage !== undefined) {
    if (typeof value.current_stage !== 'string' || !CURRENT_STAGES.has(value.current_stage)) {
      throw new TypeError('The carrier adapter returned an invalid current stage');
    }
    normalized.current_stage = value.current_stage;
  }

  for (const field of OPTIONAL_TEXT_FIELDS) {
    const fieldValue = normalized[field];
    if (fieldValue != null && typeof fieldValue !== 'string') {
      throw new TypeError(`The carrier adapter returned an invalid ${field.replaceAll('_', ' ')}`);
    }
  }
  tidyNames(normalized);
  if (normalized.last_status_text) normalized.last_status_text = withoutEmail(normalized.last_status_text);
  if (isEmptyDate(normalized.expected_delivery)) normalized.expected_delivery = null;
  if (isEmptyDate(normalized.expected_delivery_from)) delete normalized.expected_delivery_from;
  // A window across days written as one text gives both its ends, and a start that opens no
  // window with the estimate, alone or after it, says nothing.
  const written = writtenWindow(normalized.expected_delivery);
  if (written) {
    normalized.expected_delivery = written.expected_delivery;
    if (written.expected_delivery_from) normalized.expected_delivery_from = written.expected_delivery_from;
    else delete normalized.expected_delivery_from;
  }
  if (normalized.expected_delivery_from != null && !windowOpens(normalized.expected_delivery_from, normalized.expected_delivery)) {
    delete normalized.expected_delivery_from;
  }
  if (isFinalStage(normalized.current_stage ?? normalized.status)) endEstimate(normalized);
  const weight = normalized.weight_kg;
  if (weight != null && (typeof weight !== 'number' || !Number.isFinite(weight) || weight < 0)) {
    throw new TypeError('The carrier adapter returned an invalid parcel weight');
  }
  // A form's smallest values, a gram and one unit a side, stand for a parcel nobody weighed or measured.
  if (weight === 0.001) normalized.weight_kg = null;
  if (/^1 × 1 × 1(?!\d|[.,])/.test(normalized.dimensions_text ?? '')) normalized.dimensions_text = null;
  // A single letter names no service (SF Express's "e").
  if (typeof normalized.service_name !== 'string' || !/\S.*\S/.test(normalized.service_name) || normalized.service_name.length > 80) {
    delete normalized.service_name;
  }
  if (typeof normalized.shipping_partner !== 'string' || !/\S.*\S/.test(normalized.shipping_partner) || normalized.shipping_partner.length > 80) {
    delete normalized.shipping_partner;
  }
  if (normalized.signature_required !== true) delete normalized.signature_required;
  // The sentence of a wait that is over says nothing.
  if (!waitingReason(normalized.current_stage, normalized.waiting_reason).waiting_reason) delete normalized.waiting_reason;
  const charges = importCharges(normalized.import_charges);
  if (charges) normalized.import_charges = charges;
  else delete normalized.import_charges;

  // A USPS routing barcode opens with the recipient's ZIP code. A reported
  // number keeps only the package identifier after it, and is dropped when
  // that identifier cannot be split off cleanly.
  for (const field of NUMBER_FIELDS) {
    const number = normalized[field];
    if (typeof number !== 'string' || !USPS_ROUTING_BARCODE.test(normalizeTrackingNumber(number))) continue;
    const pic = uspsPackageIdentifier(number);
    if (pic) normalized[field] = pic;
    else delete normalized[field];
  }

  // Optional routing evidence must not discard otherwise valid tracking history.
  // A carrier can report a verified downstream reference without naming the
  // operator. Preserve that independent evidence for catalog-based discovery.
  if ((normalized.delivery_carrier != null && (typeof normalized.delivery_carrier !== 'string'
      || !Object.hasOwn(CARRIER_CATALOG, normalized.delivery_carrier)))
    || (normalized.delivery_tracking_number != null && (typeof normalized.delivery_tracking_number !== 'string'
      || !/^[A-Z0-9]{4,40}$/.test(normalized.delivery_tracking_number)))) {
    delete normalized.delivery_carrier;
    delete normalized.delivery_tracking_number;
  }
  if (!normalized.delivery_carrier || normalized.delivery_carrier_source !== 'scans') delete normalized.delivery_carrier_source;
  // A shipment's numbers, as the carrier's identifiers compare: letters and digits. Its parcels stand only beside it.
  const shipment = shipmentNumber(normalized.shipment_number);
  const pieces = shipment ? pieceNumbers(normalized.piece_numbers) : null;
  if (shipment) normalized.shipment_number = shipment;
  else delete normalized.shipment_number;
  if (pieces) normalized.piece_numbers = pieces;
  else delete normalized.piece_numbers;
  if (typeof normalized.destination_country !== 'string' || !/^[A-Z]{2}$/.test(normalized.destination_country)) {
    delete normalized.destination_country;
  }
  if (typeof normalized.destination_country_name !== 'string' || normalized.destination_country_name.length > 80) {
    delete normalized.destination_country_name;
  }
  // Completeness flags qualify the history; one that is not a boolean says nothing.
  for (const flag of ['summary_only', 'history_truncated'] as const) {
    if (typeof normalized[flag] !== 'boolean') delete normalized[flag];
  }
  const waits = (normalized.current_stage ?? (normalized.status === 'delivered' ? 'delivered' : 'ready_for_pickup')) === 'ready_for_pickup';
  if (!waits || !isPickupDeadline(normalized.pickup_deadline)) delete normalized.pickup_deadline;
  // A point's hours stand beside the point.
  const hours = waits && normalized.pickup_point ? pickupHours(normalized.pickup_hours) : null;
  if (hours) normalized.pickup_hours = hours;
  else delete normalized.pickup_hours;
  // A withdrawal stands only beside no estimate.
  if (normalized.expected_delivery_withdrawn !== true || normalized.expected_delivery != null) delete normalized.expected_delivery_withdrawn;
  const ahead = normalized.written_ahead;
  if (!Array.isArray(ahead) || !ahead.length || ahead.length > MAX_WRITTEN_AHEAD
    || !ahead.every((clock) => typeof clock === 'string' && WRITTEN_AHEAD_CLOCK.test(clock))) delete normalized.written_ahead;
  const planned = plannedEvents(normalized.planned_events);
  if (planned.length) normalized.planned_events = planned;
  else delete normalized.planned_events;
  const unread = Array.isArray(normalized.unread_estimates)
    ? [...new Set(normalized.unread_estimates.filter((field): field is string => typeof field === 'string' && UNREAD_ESTIMATE_FIELD.test(field)))]
      .slice(0, MAX_UNREAD_ESTIMATES)
    : [];
  if (unread.length) normalized.unread_estimates = unread;
  else delete normalized.unread_estimates;
  // A value stands only under a field the result names, and only as a number, a boolean or short text.
  const values = isRecord(normalized.unread_estimate_values)
    ? Object.fromEntries(Object.entries(normalized.unread_estimate_values).flatMap(([field, value]) => {
      const plain = unread.includes(field) ? unreadEstimateValue(value) : undefined;
      return plain === undefined ? [] : [[field, plain]];
    }))
    : {};
  if (Object.keys(values).length) normalized.unread_estimate_values = values;
  else delete normalized.unread_estimate_values;

  if (!isReturnState(normalized.return_state)) delete normalized.return_state;
  const rawEvents = normalized.events ?? [];
  if (!Array.isArray(rawEvents)) {
    throw new TypeError('The carrier adapter returned invalid tracking events');
  }
  const towns = jAndTGermanyTowns(rawEvents.filter(isRecord));
  normalized.events = rawEvents.map((rawEvent) => {
    if (!isRecord(rawEvent)) {
      throw new TypeError('The carrier adapter returned an invalid tracking event');
    }
    for (const field of EVENT_TEXT_FIELDS) {
      const fieldValue = rawEvent[field];
      if (fieldValue != null && typeof fieldValue !== 'string') {
        throw new TypeError('The carrier adapter returned an invalid tracking event');
      }
    }
    const event = { ...rawEvent };
    // An e-mail address in a scan's words, the recipient's, goes wherever the history is shown. A place
    // naming one is someone's contact details.
    for (const field of ['description', 'original_description'] as const) {
      if (event[field]) event[field] = withoutEmail(event[field]);
    }
    if (event.original_description === '') delete event.original_description;
    if (event.location && namesEmail(event.location)) delete event.location;
    // A blank place or a placeholder is no place, and a label beside a town goes. A site's code is its town, and
    // a warehouse's at a line's receiving point is no country.
    if (typeof event.location === 'string') {
      const place = towns.get(event.location.trim()) ?? shownPlace(event.location);
      if (place && !warehouseCode(place, event.original_description ?? event.description ?? '')) event.location = place;
      else delete event.location;
    }
    if (event.point !== undefined) {
      const point = isRecord(event.point) ? eventPoint(event.point.latitude, event.point.longitude) : null;
      if (point) event.point = point;
      else delete event.point;
    }
    const action = isRecipientAction(event.recipient_action) ? event.recipient_action : recipientAction(event.description);
    if (action) event.recipient_action = action;
    else delete event.recipient_action;
    // On the way back neither the address nor a day for the delivery matters any more.
    if (!isReturnState(event.return_state) && (event.address_problem === true || isAddressProblem(event.description))) event.address_problem = true;
    else delete event.address_problem;
    if (!isReturnState(event.return_state) && (event.appointment_needed === true || isAppointmentNeeded(event.description))) event.appointment_needed = true;
    else delete event.appointment_needed;
    if (event.timed_position !== true) delete event.timed_position;
    if (!isReturnState(event.return_state)) delete event.return_state;
    return event;
  });
  withTieOrder(normalized.events);
  // Some carriers keep naming a pickup point on a parcel the courier brought to
  // the door: the one it waited at before going back out, or the one it would
  // have gone to.
  if (normalized.pickup_point != null && deliveredToDoor(normalized)) delete normalized.pickup_point;
  // Many keep naming the courier of a round that is over. A host hides by these fields what names them, so each stays
  // while the scans or the status line hold it in words that don't tell what it is. A delivery's words it never shows.
  if ((normalized.courier_name || normalized.courier_phone) && courierGone(normalized)) {
    const texts = [normalized.last_status_text, ...normalized.events.flatMap(({ stage, description, location }) => [stage === 'delivered' ? null : description, location])];
    for (const field of ['courier_name', 'courier_phone'] as const) {
      const value = normalized[field];
      if (!value || !texts.some((text) => hiddenByFieldAlone(text, value))) delete normalized[field];
    }
  }
  return normalized;
}
