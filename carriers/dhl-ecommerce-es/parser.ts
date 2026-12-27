import { isCttExpressTrackingNumber } from '../../core/detection/cttExpress.js';
import { IndeterminateError, InvalidInputError, SchemaError } from '../../core/errors/index.js';
import type { CarrierEvent, CarrierResult } from '../../core/result/index.js';
import { dayHours, pickupHours, pointTimeZone, type DayHours, type PickupHours } from '../../core/result/pickupHours.js';
import type { Stage } from '../../core/status/index.js';
import { readAnnouncedReturn } from '../../core/status/returnLeg.js';
import { paddedDate } from '../../core/time/fields.js';
import { calendarDay } from '../../core/time/index.js';
import { clean } from '../../core/transport/index.js';
import { isRecord } from '../../core/types.js';
import { dhlEcommerceEsStatus, dhlEcommerceEsSummaryStage, isDhlEcommerceEsNote, statusForStage } from './status.js';

const PROVIDER = 'DHL eCommerce Iberia';
const MAX_SCANS = 1_000;
const MAX_EVENTS = 100;
/** Stages that end a parcel's journey; a later notice does not undo them. */
const FINAL: readonly Stage[] = ['delivered', 'returned'];
/** A later delivery round, failed attempt or wait at a ServicePoint shows the journey had not ended. */
const ROUND: readonly Stage[] = ['out_for_delivery', 'failed_attempt', 'ready_for_pickup'];
/** The registration scan is filed under head office, which is not a place. */
const HEAD_OFFICE = new Set(['central', 'center', 'centro']);

/**
 * The numbers the Iberian portal answers: its own ten and twelve digits, the
 * short alias of an inbound parcel, S10 items, DHL licence plates and the
 * twenty-two digits of the CTT Express label.
 */
export function normalizeDhlEcommerceEsNumber(raw: string): string {
  const number = raw.trim().toUpperCase().replace(/[\s.-]/g, '');
  if (!/^(?:\d{10}|\d{12}|\d{22}|[A-Z]{2}\d{7}0|[A-Z]{2}\d{9}[A-Z]{2}|JJD[A-Z0-9]{8,30}|JVGL[A-Z0-9]{8,30}|3S[A-Z0-9]{9,18})$/.test(number)) {
    throw new InvalidInputError(PROVIDER, 'DHL eCommerce Iberia tracking requires a shipment number or a DHL parcel barcode');
  }
  return number;
}

/** The portal shows the weight in kilos, as a string. */
function weightKg(value: unknown): number | undefined {
  const text = typeof value === 'number' ? String(value) : typeof value === 'string' ? value.trim() : '';
  const weight = /^\d{1,6}(?:[.,]\d{1,3})?$/.test(text) ? Number(text.replace(',', '.')) : NaN;
  return weight > 0 && weight <= 100_000 ? weight : undefined;
}

/** Scans carry the depot's wall clock and no offset. */
function scanClock(date: unknown, time: unknown): { local_time?: string } {
  const day = typeof date === 'string' ? /^(\d{2})\/(\d{2})\/(\d{4})$/.exec(paddedDate(date)) : null;
  const clock = typeof time === 'string' ? /^(\d{2}):(\d{2})$/.exec(paddedDate(time)) : null;
  const iso = day && calendarDay(Number(day[3]), Number(day[2]), Number(day[1]));
  return iso && clock && Number(clock[1]) < 24 && Number(clock[2]) < 60 ? { local_time: `${iso}T${clock[1]}:${clock[2]}:00` } : {};
}

/** Status numbers after which the page shows no expected day: at the ServicePoint, delivered, never handed over; and going back. */
const NO_ESTIMATE: ReadonlySet<unknown> = new Set([5, 7, 8, 10, 12, 13, 14]);

/** "Expected date of delivery" on the page: a day, written as its midnight in UTC. */
function expectedDay(value: unknown): string | null {
  const day = typeof value === 'string' ? /^(20\d{2})-(\d{2})-(\d{2})(?:T|$)/.exec(value.trim()) : null;
  return (day && calendarDay(Number(day[1]), Number(day[2]), Number(day[3]))) || null;
}

/** "Collect it before" on the page, as "dd/mm/yyyy" and a clock: the day before it is the last one, "Today is the last day to collect it". */
function lastDayToCollect(value: unknown): string | null {
  const day = typeof value === 'string' ? /^(\d{1,2})\/(\d{1,2})\/(20\d{2})(?: |$)/.exec(value.trim()) : null;
  const before = day && calendarDay(Number(day[3]), Number(day[2]), Number(day[1]));
  return before ? new Date(Date.parse(before) - 86_400_000).toISOString().slice(0, 10) : null;
}

/** The delivering depot's code: the page takes 71, 73 and 74 for Portugal, and Spain's are its provinces' own, 01 to 52. */
function countryOfDepot(value: unknown): string | undefined {
  const depot = typeof value === 'string' ? value.trim() : '';
  return /^7[134]$/.test(depot) ? 'PT' : /^(?:0[1-9]|[1-4]\d|5[0-2])$/.test(depot) ? 'ES' : undefined;
}

/**
 * The shipment's own number, which the page shows whichever of its numbers was asked: "28 6012345670" is 2812345670.
 * A shipment of one parcel names that parcel's barcode too.
 */
function shipment(payload: Record<string, unknown>, number: string): Pick<CarrierResult, 'shipment_number' | 'piece_numbers'> {
  const own = typeof payload.TLGNumber === 'string' ? /^(\d{2}|[A-Z]{2}) \d{2}(\d{8})$/.exec(payload.TLGNumber.trim())?.slice(1).join('') : undefined;
  if (!own || (/^(?:\d{2}|[A-Z]{2})\d{8}$/.test(number) && number !== own)) return {};
  const parcel = typeof payload.LicensePlate === 'string' ? payload.LicensePlate.trim().toUpperCase() : '';
  const single = String(payload.ItemsNumber) === '1' && /^[A-Z0-9]{10,35}$/.test(parcel) && (!/^(?:JJD|JVGL|3S)/.test(number) || number === parcel);
  return { shipment_number: own, ...(single ? { piece_numbers: [parcel] } : {}) };
}

/**
 * The ServicePoint's name, then its street and "postcode town", as the page's
 * ServicePoint card shows them. The name alone when the street or town is missing.
 */
function servicePoint(raw: unknown): string {
  const point = isRecord(raw) ? raw : {};
  const name = clean(point.Name, 120);
  const street = clean(point.Address, 120);
  const town = clean(point.Location, 80);
  if (!name || !street || !town) return name;
  return [name, street, [clean(point.ZipCode, 16), town].filter(Boolean).join(' ')].join('\n');
}

/** The ServicePoint's week from Monday (1), a day as "09:00 - 14:00 | 17:00 - 20:00": the page calls one without times closed. */
function servicePointHours(raw: unknown, country: string | undefined, readAt: Date): PickupHours | null {
  if (!isRecord(raw) || !Array.isArray(raw.Schedules)) return null;
  const listed = raw.Schedules.filter(isRecord);
  const week = [1, 2, 3, 4, 5, 6, 7].map((weekday): DayHours | null => {
    const rows = listed.filter((row) => row.DayOfWeek === weekday);
    if (rows.length !== 1) return null;
    const times = rows[0]!.TimeRange;
    if (times === undefined || times === null || times === '') return [];
    return typeof times === 'string' ? dayHours(times.split('|').map((range): [string, string] => {
      const [from = '', until = '', ...more] = range.split('-').map((clock) => clock.trim());
      return more.length ? ['', ''] : [from, until];
    })) : null;
  });
  // Seven days without times are a point whose hours nobody filled in.
  if (!week.some((day) => day?.length)) return null;
  return pickupHours({ time_zone: pointTimeZone(country ?? /^[A-Z]{2}(?=-)/.exec(clean(raw.Code, 40))?.[0], raw.ZipCode), read_at: readAt.toISOString(), week });
}

function code(value: unknown): string | undefined {
  if (value === undefined || value === null || value === '') return undefined;
  if (typeof value !== 'string' || !/^[A-Z0-9]{1,12}$/.test(value)) throw new SchemaError(PROVIDER, 'DHL eCommerce Iberia returned an invalid scan code');
  return value;
}

export function parseDhlEcommerceEs(payload: unknown, rawNumber: string, readAt = new Date()): CarrierResult {
  const number = normalizeDhlEcommerceEsNumber(rawNumber);
  if (!isRecord(payload)) throw new SchemaError(PROVIDER, 'DHL eCommerce Iberia returned an invalid tracking response');
  // The portal echoes the number it looked up. A different one is another shipment.
  if (typeof payload.ExpeditionNumber !== 'string' || payload.ExpeditionNumber.toUpperCase() !== number) {
    throw new SchemaError(PROVIDER, 'DHL eCommerce Iberia did not return the requested shipment');
  }
  if (!Array.isArray(payload.Tracking) || payload.Tracking.length > MAX_SCANS) {
    throw new SchemaError(PROVIDER, 'DHL eCommerce Iberia returned invalid tracking events');
  }
  // The feed is newest first. Local clocks of two countries are never sorted.
  const events: (CarrierEvent & { stage?: Stage; local_time?: string })[] = [];
  for (const row of payload.Tracking) {
    const wording = isRecord(row) ? clean(row.Description, 200) : '';
    if (!isRecord(row) || !wording) throw new SchemaError(PROVIDER, 'DHL eCommerce Iberia returned an invalid parcel scan');
    // The registration scan has no code of its own, only its DOC solution.
    const scanCode = code(row.Code) ?? (row.SolutionCode === 'DOC' ? 'DOC' : undefined);
    const town = clean(row.Town, 80);
    const location = HEAD_OFFICE.has(town.toLowerCase()) ? '' : town;
    const { movement, stage } = dhlEcommerceEsStatus(scanCode, wording);
    events.push({ ...(scanCode ? { provider_code: scanCode } : {}),
      description: movement && location ? `${wording} ${location}` : wording,
      ...(location ? { location } : {}), ...scanClock(row.Date, row.Time),
      ...(stage ? { stage, stage_source: 'carrier_map' } : {}) });
  }
  if (!events.length) throw new IndeterminateError(PROVIDER, 'DHL eCommerce Iberia returned no parcel history');
  for (const [index, event] of events.entries()) {
    // The recipient's request for a ServicePoint, written at the minute of its result, came before it.
    const older = events[index + 1];
    if (event.provider_code === 'SPO' && older?.provider_code === 'AS' && event.local_time && event.local_time === older.local_time) {
      [events[index], events[index + 1]] = [older, event];
    }
  }
  for (const [index, event] of events.entries()) {
    // On its way to the ServicePoint straight after Out for delivery, the round carries it there.
    const before = events.slice(index + 1).find((older) => older.stage);
    if (event.provider_code === 'ES' && before?.stage === 'out_for_delivery') event.stage = 'out_for_delivery';
  }
  // The shipment's data can reach DHL after the parcel: hours after the pickup, the day after an arrival. It then keeps
  // the stage of the scan before it, and the parcel's newest scan stands. So does a note on the delivery ("Additional
  // instructions for the delivery have been updated"), and the way to the ServicePoint written after the arrival there.
  const papers = new Set<CarrierEvent>();
  let before: Stage | undefined;
  for (const event of [...events].reverse()) {
    if (before && (event.provider_code === 'DOC' || isDhlEcommerceEsNote(event.provider_code)
      || (event.provider_code === 'ES' && before === 'ready_for_pickup'))) {
      Object.assign(event, { stage: before, stage_source: 'none' });
      papers.add(event);
    }
    before = event.stage ?? before;
  }
  readAnnouncedReturn(events, { starts: (event) => event.provider_code === 'RT' });
  const latest = events.find((event) => !papers.has(event))!;
  const final = events.findIndex((event) => event.stage && FINAL.includes(event.stage));
  const reopened = events.slice(0, Math.max(final, 0)).some((event) => event.stage && ROUND.includes(event.stage));
  const current = final >= 0 && !reopened ? events[final]! : latest;
  const stage = current.stage ?? dhlEcommerceEsSummaryStage(payload.Status);
  const weight = weightKg(payload.Weight);
  // The ServicePoint is where the parcel waits while it is ready there, and where it was
  // collected when the shipment says it was delivered there and the recipient picked it up.
  const waits = stage === 'ready_for_pickup';
  const collected = stage === 'delivered' && current.provider_code === 'RS' && payload.DeliveredInServicePoint === true;
  const point = waits || collected ? servicePoint(payload.ServicePoint) : '';
  // CTT Express delivers DHL's consumer parcels in Spain under its own label code.
  const partner = typeof payload.ShippingCode === 'string' ? payload.ShippingCode.trim() : '';
  const expected = waits || (stage && FINAL.includes(stage)) || NO_ESTIMATE.has(payload.Status) ? null : expectedDay(payload.DeliveryDate);
  const deadline = waits ? lastDayToCollect(payload.PickupDate) : null;
  const service = clean(payload.Product, 80);
  const country = countryOfDepot(payload.DestinationCode);
  const hours = waits && point ? servicePointHours(payload.ServicePoint, country, readAt) : null;
  return {
    status: stage ? statusForStage(stage) : 'unknown',
    ...(stage ? { current_stage: stage, current_stage_source: 'carrier_map' } : {}),
    last_status_text: current.description ?? null,
    last_update: null,
    ...(events[0]!.local_time ? { last_update_local: events[0]!.local_time } : {}),
    expected_delivery: expected,
    ...(country ? { destination_country: country } : {}),
    ...(service ? { service_name: service } : {}),
    ...(weight !== undefined ? { weight_kg: weight } : {}),
    ...(point ? { pickup_point: point } : {}),
    ...(hours ? { pickup_hours: hours } : {}),
    ...(deadline ? { pickup_deadline: deadline } : {}),
    ...shipment(payload, number),
    ...(isCttExpressTrackingNumber(partner) && partner !== number
      ? { delivery_carrier: 'ctt-express', delivery_tracking_number: partner } : {}),
    events: events.slice(0, MAX_EVENTS),
  };
}
