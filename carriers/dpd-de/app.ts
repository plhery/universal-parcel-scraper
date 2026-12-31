import { DateTime } from 'luxon';
import { CarrierError, IndeterminateError, SchemaError, TransportError } from '../../core/errors/index.js';
import type { CarrierEvent, CarrierResult, CarrierStatus } from '../../core/result/index.js';
import { lastMovement } from '../../core/result/pickup.js';
import { windowEstimate, type WindowEstimate } from '../../core/result/window.js';
import { broughtToAddress } from '../../core/status/deliveredTo.js';
import type { ClassifiedStatus, Stage } from '../../core/status/index.js';
import { paddedDate } from '../../core/time/fields.js';
import { calendarDay, isoTime, zonedTime } from '../../core/time/index.js';
import { clean } from '../../core/transport/index.js';
import type { XmlNode } from '../../core/transport/xml.js';
import { API_LABELS } from '../dpd/status.js';
import {
  children, DpdAppService, DpdOtherCountryError, invalid, one, optional, PostcodeRejected, scalar, SessionExpired, type DpdDePartner,
} from './service.js';
import { DPD_DE_APP_DEPOT_SCAN, DPD_DE_DAY_ANNOUNCEMENT, dpdDeAppScanStage, dpdDeScanKey, isDpdDeAppNotice } from './status.js';

/** How long the shop's record is waited for at most, and what of the lookup's time is kept to answer without it. */
const SHOP_MS = 5_000;
const ANSWER_MS = 500;

/** The app's progress rail: one coarse state for the whole parcel. */
export const DPD_DE_APP_RAIL: Readonly<Record<string, ClassifiedStatus>> = {
  ACCEPTED: { status: 'pending', stage: 'registered' },
  ON_THE_ROAD: { status: 'in_transit', stage: 'in_transit' },
  AT_DELIVERY_DEPOT: { status: 'in_transit', stage: 'in_transit' },
  OUT_FOR_DELIVERY: { status: 'out_for_delivery', stage: 'out_for_delivery' },
  DELIVERED: { status: 'delivered', stage: 'delivered' },
  // Set while the return travels and after it reaches the sender: its own scans tell them apart.
  RETURN_TO_SENDER: { status: 'exception', stage: 'exception' },
};

// A driver's name that is a company's or a role.
const NO_PERSON = /\b(?:DPD|GmbH|UG|KG|OHG|AG|Transporte?|Logisti(?:k|cs)|Spedition|Kurier(?:dienst)?|Zusteller(?:in)?|Fahrer(?:in)?|Driver)\b/i;

// Wording that names who took the parcel.
const NAMES_TAKER = /\b(?:delivered to|signed (?:for )?by|received by)\b/i;

const affirmative = (value: string) => value === 'true' || value === '1';
const placeholderDay = (day: string) => day === '2000-01-01' || day === '0001-01-01';

/** Validate source digits without assigning a zone to an offset-less estimate. */
function estimateClock(raw: string) {
  if (!/^\d{4}-\d{2}-\d{2}T(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.\d+)?(?:Z|[+-](?:[01]\d|2[0-3]):[0-5]\d)?$/.test(raw)
    || placeholderDay(raw.slice(0, 10))) return null;
  return isoTime(raw, 'UTC');
}

function estimateDay(raw: string): string | null {
  if (estimateClock(raw)) return raw.slice(0, 10);
  const iso = /^(\d{4})-(\d{2})-(\d{2})$/.exec(raw);
  const display = /^(\d{2})\.(\d{2})\.(\d{4})$/.exec(paddedDate(raw));
  const day = iso ? calendarDay(Number(iso[1]), Number(iso[2]), Number(iso[3]))
    : display ? calendarDay(Number(display[3]), Number(display[2]), Number(display[1])) : null;
  return day && !placeholderDay(day) ? day : null;
}


function announcedDay(wording: string): string | null {
  const date = DPD_DE_DAY_ANNOUNCEMENT.test(wording) ? /\bdelivered on:\s*(?:[A-Za-z]+,\s*)?(\d{2}\.\d{2}\.\d{4})$/i.exec(paddedDate(wording))?.[1] : undefined;
  return date ? estimateDay(date) : null;
}

/**
 * Specified dates are forecasts, never scans; delivered display dates are actuals. The live window
 * is a slot within one day and its days across several. A changed date the app gives no new day
 * or window for withdraws the earlier one, an announcement's among them.
 */
function deliveryEstimate(tracking: XmlNode, announced: string | null): WindowEstimate & { expected_delivery_withdrawn?: true } {
  const planned = optional(tracking, 'NewDeliveryInfo');
  const day = planned && affirmative(scalar(planned, 'PlannedDeliveryDateSpecified', 8))
    ? estimateDay(scalar(planned, 'PlannedDeliveryDate', 64)) : null;
  // The app displays a changed delivery day ahead of its previous forecast.
  if (day && planned && affirmative(scalar(planned, 'DateChanged', 8))) return { expected_delivery: day };
  const live = optional(tracking, 'LiveTracking');
  if (live && affirmative(scalar(live, 'EstimatedDeliveryDateTimeSpecified', 8))) {
    const from = scalar(live, 'EstimatedDeliveryDateTimeFrom', 64);
    const to = scalar(live, 'EstimatedDeliveryDateTimeTo', 64);
    const start = estimateClock(from);
    const end = estimateClock(to);
    const hasOffset = (value: string) => /(?:Z|[+-]\d{2}:\d{2})$/.test(value);
    if (start && end && hasOffset(from) === hasOffset(to) && end.timestamp >= start.timestamp) {
      // An explicit instant can be shown on the German delivery clock. Unresolved
      // wall clocks retain their digits, without receiving an invented offset.
      const display = (raw: string, timestamp: number) => hasOffset(raw)
        ? DateTime.fromMillis(timestamp, { zone: 'Europe/Berlin' }).toFormat('yyyy-MM-dd HH:mm')
        : raw.slice(0, 16).replace('T', ' ');
      return windowEstimate(display(from, start.timestamp), display(to, end.timestamp));
    }
  }
  // DeliveryDateTime is display text and can omit the year: never invent it.
  const shown = estimateDay(scalar(tracking, 'DeliveryDateTime', 64));
  if (!day && planned && affirmative(scalar(planned, 'DateChanged', 8))) {
    return shown ? { expected_delivery: shown } : { expected_delivery: null, expected_delivery_withdrawn: true };
  }
  return { expected_delivery: day ?? announced ?? shown };
}

/** A `dd.MM.yyyy HH:mm` wall clock as `yyyy.MM.dd HH:mm`, which sorts; else empty. */
function sortable(wall: string): string {
  const parts = /^(\d{2})\.(\d{2})\.(\d{4}) (\d{2}:\d{2})$/.exec(wall);
  return parts ? `${parts[3]}.${parts[2]}.${parts[1]} ${parts[4]}` : '';
}

/** A two-letter country, where the service puts a placeholder three-letter one for an unknown depot. */
function countryOf(node: XmlNode | undefined): string {
  const country = node ? scalar(node, 'Country', 8) : '';
  return /^[A-Z]{2}$/.test(country) ? country : '';
}

/** As on the guest API: a parcel waiting at a shop is out for delivery, and a failed attempt stays in transit. */
function statusOf(stage: string | undefined): CarrierStatus {
  if (stage === 'delivered' || stage === 'out_for_delivery' || stage === 'exception') return stage;
  if (stage === 'ready_for_pickup') return 'out_for_delivery';
  if (stage === 'returned') return 'exception';
  if (stage === 'registered') return 'pending';
  return stage ? 'in_transit' : 'unknown';
}

/** The shop a scan names, as `<PUDO id>|<shop name>` under additional code 999. */
function shopOf(row: XmlNode): { id: string; name: string } | undefined {
  for (const entry of children(row, 'TrackingScanAdditionalList').flatMap(list => children(list, 'TrackingScanAdditionalType'))) {
    const named = scalar(entry, 'AdditionalCode', 8) === '999' && /^([A-Z]{2}\d{1,12})\|(.{1,120})$/.exec(scalar(entry, 'Description', 200));
    if (named && named[2]!.trim()) return { id: named[1]!, name: named[2]!.trim() };
  }
  return undefined;
}

/** Why an attempt failed, as DPD writes it under the scan's additional codes: "Consignee not located, notification has been left". */
function reasonOf(row: XmlNode): string {
  const reasons = children(row, 'TrackingScanAdditionalList').flatMap(list => children(list, 'TrackingScanAdditionalType'))
    .filter(entry => scalar(entry, 'AdditionalCode', 8) !== '999').map(entry => scalar(entry, 'Description', 200).replace(/\.$/, ''));
  return [...new Set(reasons)].filter(Boolean).join('; ');
}

/** A field the result can do without: empty, rather than a refused reply, when it is missing, repeated or not text. */
function spare(node: XmlNode | undefined, name: string, max: number): string {
  const matches = node ? children(node, name) : [];
  return matches.length === 1 && !matches[0]!.children.length ? clean(matches[0]!.text ?? '', max) : '';
}

/**
 * The recipient as the service shows them: the order's receiver name, else the delivery
 * address's, and the address the parcel goes to, else its label's. A parcel bound for a shop
 * or a neighbour can carry theirs there, so only the order's name is read. The anonymous view
 * leaves them empty.
 */
function recipientOf(tracking: XmlNode): Pick<CarrierResult, 'receiver_name' | 'receiver_address'> {
  const elsewhere = affirmative(spare(children(tracking, 'DeliveryParcelShop')[0], 'isParcelShopDelivery', 8))
    || ['ParcelShop', 'Neighbour'].includes(spare(children(tracking, 'NewDeliveryInfo')[0], 'NewShipAddressGroup', 20));
  const addresses = elsewhere ? [] : ['ShipAddress', 'LabelAddress'].map(name => children(tracking, name)).flatMap(found => (found.length === 1 ? found : []));
  const line = (address: XmlNode, ...fields: string[]) => fields.map(field => spare(address, field, 120)).filter(Boolean).join(' ');
  const name = spare(children(tracking, 'OrderInfo')[0], 'ReceiverName', 120) || addresses.map(address => spare(address, 'Name', 120)).find(Boolean);
  const place = addresses.map(address => [line(address, 'Street', 'HouseNo'), line(address, 'ZipCode', 'City')].filter(Boolean).join('\n')).find(Boolean);
  return { ...(name ? { receiver_name: name } : {}), ...(place ? { receiver_address: place } : {}) };
}

/** The driver live tracking names, else the one the delivery's tip is for: a person, never DPD or a haulier. */
function driverOf(tracking: XmlNode): Pick<CarrierResult, 'courier_name'> {
  const name = ['LiveTracking', 'DriverTip'].map(part => spare(children(tracking, part)[0], 'DriverName', 60)).find(Boolean) ?? '';
  return /^\p{L}[\p{L}\p{M} .'’-]+$/u.test(name) && !NO_PERSON.test(name) ? { courier_name: name } : {};
}

/** Every parcel of a shipment of several, when the order lists as many as it counts, this one among them. */
function shipmentOf(order: XmlNode, number: string): Pick<CarrierResult, 'shipment_number' | 'piece_numbers'> {
  const shipment = spare(order, 'MPSID', 40);
  const pieces: string[] = spare(order, 'ParcelNoList', 5000).match(/\b\d{14}\b/g) ?? [];
  return shipment && pieces.length > 1 && pieces.length === Number(spare(order, 'Collis', 8)) && pieces.includes(number)
    ? { shipment_number: shipment, piece_numbers: pieces } : {};
}

/** The product the newest scan names: "DPD CLASSIC" of "DPD CLASSIC,B2C". */
function serviceOf(rows: readonly XmlNode[]): Pick<CarrierResult, 'service_name'> {
  const service = rows.map(row => spare(row, 'ServiceCode_Description_ENG', 80).split(',')[0]!.trim()).filter(Boolean).at(-1);
  return service ? { service_name: service } : {};
}

/** The measured length, width and height, in millimetres; the shipper's own figures are not read. */
function dimensionsOf(order: XmlNode): string | null {
  const sides = ['Length', 'Width', 'Height'].map(name => scalar(order, name, 16));
  if (!sides.every(side => /^\d{1,5}$/.test(side) && Number(side) > 0)) return null;
  return `${sides.map(side => Number(side) / 10).join(' × ')} cm`;
}

/** DPD's record of the sender's order data, by its `dpdDeScanKey`. */
const ORDER_RECORD = 'Order information has been transmitted to DPD.';

/**
 * Scans arrive oldest first, with a facility's wall clock and no offset. `shop` is the PUDO id of
 * the shop the result names as its pickup point, else empty.
 */
export function parseDpdDeApp(data: XmlNode, scans: XmlNode, number: string): { result: CarrierResult; shop: string } {
  const tracking = one(data, 'TrackingData');
  if (scalar(tracking, 'ParcelNo', 40) !== number) throw new SchemaError('DPD Germany', 'DPD Germany returned a different parcel');
  const rows = children(one(scans, 'TrackingScanList'), 'TrackingScan');
  if (rows.length > 500) invalid();
  const events: CarrierEvent[] = [];
  const seen = new Map<string, CarrierEvent>();
  let placed = '';
  // The newest scan's wall clock, as `yyyy.MM.dd HH:mm`.
  let newest = '';
  let announced: string | null = null;
  let shop: ReturnType<typeof shopOf>;
  // Oldest first: whether the parcel waited at a shop for its recipient, and the stage before.
  let waited = false;
  let previous: Stage | undefined;
  for (const row of rows) {
    const wording = scalar(row, 'StatusText', 500);
    if (!wording) invalid();
    // These rows may carry no scan clock. The date is in the announcement itself.
    if (DPD_DE_DAY_ANNOUNCEMENT.test(wording)) {
      announced = announcedDay(wording);
      continue;
    }
    const day = scalar(row, 'ScanDate', 16);
    const time = scalar(row, 'ScanTime', 16);
    const wall = paddedDate(`${day} ${time}`);
    if (!/^\d{2}\.\d{2}\.\d{4} \d{2}:\d{2}$/.test(wall)) invalid();
    if (sortable(wall) > newest) newest = sortable(wall);
    const place = /^(.{1,120}) \(([A-Z]{2})\)$/.exec(scalar(row, 'Location'));
    if (place) placed = place[2]!;
    const key = dpdDeScanKey(wording);
    // German facilities keep German civil time, and so does the order's record, wherever the sender's depot is:
    // DPD Ireland's own copy of it comes at that instant. A clock elsewhere has no established zone.
    const german = place?.[2] === 'DE';
    const recorded = !german && key === ORDER_RECORD;
    const clock = zonedTime(wall, 'dd.MM.yyyy HH:mm', german || recorded ? 'Europe/Berlin' : 'UTC');
    if (!clock) invalid();
    const stage = dpdDeAppScanStage(key, waited, previous);
    if (stage === 'ready_for_pickup') [shop, waited] = [shopOf(row), true];
    previous = stage ?? previous;
    const event: CarrierEvent = {
      ...(german || recorded ? { time: clock.iso } : {}),
      ...(german ? {} : { local_time: clock.iso.slice(0, 19), provider_time_text: `${day} ${time}` }),
      ...(recorded ? { time_zone: 'Europe/Berlin', time_zone_basis: 'carrier' as const } : {}),
      ...(place ? { location: `${place[1]}, ${place[2]}` } : {}),
      description: wording,
      ...(stage ? { stage, stage_source: 'carrier_map' } : {}),
    };
    // DPD can list one scan twice, its reason on one of them. The scan keeps the reason.
    const identity = JSON.stringify(event);
    const listed = seen.get(identity);
    const reason = stage === 'failed_attempt' ? reasonOf(row) : '';
    if (reason && (listed ?? event).description === wording) (listed ?? event).description = `${wording} (${reason})`;
    if (listed) continue;
    seen.set(identity, event);
    events.push(event);
  }
  if (!events.length) throw new IndeterminateError('DPD Germany', 'DPD Germany returned no parcel scans');
  // The service also answers for parcels elsewhere in the group, and its recipient address reads
  // Germany for them too. Where the parcel is now, as the guest API's current country: the newest
  // placed scan, else the depot of the last status. The scans can stop at the border while the last
  // status follows the parcel on: a status newer than every scan, at a depot abroad, places it there.
  const status = children(tracking, 'LastStatusInfo')[0];
  const depot = status && children(status, 'DepotData').flatMap(data => children(data, 'Address'))[0];
  const moved = countryOf(depot) !== 'DE' && sortable(paddedDate(spare(status, 'StatusDate', 32).replace(',', ''))) > newest;
  const country = (moved && countryOf(depot)) || placed || countryOf(depot);
  if (country && country !== 'DE') {
    // The reply goes with the error: it stands when no source abroad holds the parcel.
    let answer: CarrierResult | undefined;
    try {
      answer = reply(tracking, rows, events, announced, shop).result;
    } catch {
      // A reply that cannot be read leaves the parcel placed abroad all the same.
    }
    throw new DpdOtherCountryError(country, answer);
  }
  return reply(tracking, rows, events, announced, shop);
}

/** The result of a reply whose scans come oldest first, and the PUDO id of the shop it names as its pickup point, else empty. */
function reply(
  tracking: XmlNode, rows: readonly XmlNode[], scans: readonly CarrierEvent[], announced: string | null, shop: ReturnType<typeof shopOf>,
): { result: CarrierResult; shop: string } {
  const events = [...scans].reverse();
  const current = events[0]!;
  const railId = scalar(one(tracking, 'LastStatusInfo'), 'StatusID', 64);
  const rail = Object.hasOwn(DPD_DE_APP_RAIL, railId) ? DPD_DE_APP_RAIL[railId] : undefined;
  // A newest row that moves nothing, such as the recipient's change to the delivery, leaves the parcel at the stage of
  // the scan before it: the rail would read DPD taking the parcel over as on the way, which no scan says.
  const kept = !current.stage && isDpdDeAppNotice(current.description ?? '') ? events.find(event => event.stage)?.stage : undefined;
  const stage = current.stage ?? kept ?? rail?.stage;
  // The rail reads delivered once the driver leaves the parcel at a shop, where it waits for the
  // recipient. Delivered stands beside a newest scan that is a delivery or has no stage; beside
  // another, such as the shop holding the parcel or a failed attempt, the status follows that scan.
  const status = rail && !(rail.status === 'delivered' && stage !== 'delivered') ? rail.status : statusOf(stage);
  const order = one(tracking, 'OrderInfo');
  const kilograms = Number(scalar(order, 'Weight', 16).replace(',', '.'));
  const dimensions = dimensionsOf(order);
  const deliveredAt = status === 'delivered' ? events.find(event => event.stage === 'delivered')?.time : undefined;
  // The shop holding the parcel, or that it was collected from.
  const collected = stage === 'delivered' && !broughtToAddress(events.find(event => event.stage === 'delivered')?.description)
    && lastMovement(events.slice(events.findIndex(event => event.stage === 'delivered') + 1)) === 'ready_for_pickup';
  const pickup = stage === 'ready_for_pickup' || collected ? shop : undefined;
  // A wording the map does not know that names who took the parcel is no milestone: the shared rules would read a
  // delivery in it that the map did not.
  for (const event of events) {
    if (!event.stage && NAMES_TAKER.test(event.description ?? '')) Object.assign(event, { stage: 'in_transit', stage_source: 'none' });
  }
  // The first depot's scan read as DPD taking the parcel over is told in the guest API's words for it,
  // which say what its stage says, where the app's say what its rail says.
  const handedOver = current.stage === 'accepted' && current.description === DPD_DE_APP_DEPOT_SCAN;
  const result: CarrierResult = {
    status, ...(stage ? { current_stage: stage, current_stage_source: 'carrier_map' } : {}),
    last_status_text: handedOver ? API_LABELS.PARCEL_HANDED! : current.description ?? null, last_update: current.time ?? null,
    ...(affirmative(scalar(tracking, 'Delivered', 8)) || rail?.status === 'delivered' || status === 'delivered' || status === 'exception'
      || stage === 'delivered' || stage === 'ready_for_pickup' ? { expected_delivery: null } : deliveryEstimate(tracking, announced)),
    ...(current.time ? {} : { last_update_local: current.local_time }),
    ...(Number.isFinite(kilograms) && kilograms > 0 ? { weight_kg: kilograms } : {}),
    ...(dimensions ? { dimensions_text: dimensions } : {}),
    ...(deliveredAt ? { delivered_at: deliveredAt } : {}),
    ...(pickup ? { pickup_point: pickup.name } : {}),
    ...recipientOf(tracking),
    ...driverOf(tracking),
    ...serviceOf(rows),
    ...shipmentOf(order, scalar(tracking, 'ParcelNo', 40)),
    events: events.slice(0, 100),
  };
  return { result, shop: pickup?.id ?? '' };
}

/** DPD Germany's tracking through the German app's service, over the given one or a new one. */
export class DpdDeAppClient {
  readonly #service: DpdAppService;

  constructor(options: { service?: DpdAppService; partner?: DpdDePartner; fetcher?: typeof fetch; userAgent?: string; now?: () => number } = {}) {
    this.#service = options.service ?? new DpdAppService(options);
  }

  /**
   * `sessionWaitMs` is how long from its start the lookup may wait for a session still opening, also
   * for one that replaces a session the service refused; the whole `timeoutMs` by default. `waiting`
   * is called when the lookup starts waiting for one. Once `stop` aborts, the lookup stops waiting,
   * ends with its reason and reads nothing.
   * DPD checks a `postcode` against the recipient's: a rejected one gets one lookup without it, and
   * the result says which, as on the guest API.
   */
  async track(number: string, options: {
    signal: AbortSignal; timeoutMs: number; sessionWaitMs?: number; postcode?: string; stop?: AbortSignal; waiting?: () => void;
  }): Promise<CarrierResult> {
    if (!/^\d{14}$/.test(number)) throw new TypeError('DPD Germany app tracking takes 14 digits');
    const postcode = options.postcode ?? '';
    if (postcode && !/^\d{5}$/.test(postcode)) throw new TypeError('DPD Germany app tracking takes a 5-digit postcode');
    const deadline = performance.now() + options.timeoutMs;
    const left = () => Math.max(1, Math.floor(deadline - performance.now()));
    const waitEnds = Math.min(deadline, performance.now() + (options.sessionWaitMs ?? Infinity));
    try {
      for (let attempt = 0; ; attempt += 1) {
        const session = await this.#service.session(options.signal, Math.max(0, waitEnds - performance.now()), {
          waiting: options.waiting, stop: options.stop,
        });
        options.stop?.throwIfAborted();
        // Read-only: the parcel is neither added to the session nor redirected.
        const tracking = (zip: string) => this.#service.call('getTrackingData', { SessionToken: session, ParcelNo: number, DeliveryZipCode: zip,
          UpdateNewDeliveryData: 'false', addParcelIfNoTrackingdataAvailable: 'false', ParcelFlowTypeID: 'receiving' }, options.signal, left());
        try {
          let data: XmlNode;
          let verified: boolean | undefined;
          try {
            data = await tracking(postcode);
            if (postcode) verified = ['DeliveryZipCode_isValid', 'Owner'].includes(scalar(one(data, 'TrackingData'), 'DataViewStatus', 40));
          } catch (error) {
            // Also the answer for an unknown parcel, which the lookup without it then reports.
            if (!(error instanceof PostcodeRejected)) throw error;
            data = await tracking('');
            verified = false;
          }
          options.stop?.throwIfAborted();
          const scans = await this.#service.call('getTrackingScanList', { SessionToken: session, ParcelNo: number,
            DeliveryZipCode: verified ? postcode : '' }, options.signal, left());
          const { result, shop } = parseDpdDeApp(data, scans, number);
          // The scans name the shop without its address and hours, which the shop's own record adds.
          // Without it, the parcel is found all the same and its pickup point keeps the name alone.
          options.stop?.throwIfAborted();
          const spare = Math.min(SHOP_MS, left() - ANSWER_MS);
          const point = shop && spare > 0 ? await this.#service.parcelShop(shop, { signal: options.signal, timeoutMs: spare }) : undefined;
          if (point) {
            result.pickup_point = `${result.pickup_point}\n${point.address}`;
            if (point.hours && result.current_stage === 'ready_for_pickup') result.pickup_hours = point.hours;
          }
          if (verified !== undefined) result.dpd_postcode_verified = verified;
          return result;
        } catch (error) {
          if (!(error instanceof SessionExpired) || attempt) throw error;
          this.#service.expire(session);
        }
      }
    } catch (error) {
      options.signal.throwIfAborted();
      // Transport diagnostics include the credentials, the session and recipient XML.
      // Preserve the failure contract without forwarding request or body data. The
      // country a parcel is in holds neither.
      if (error instanceof DpdOtherCountryError) throw error;
      if (error instanceof CarrierError) throw new CarrierError(error.kind, 'DPD Germany', `DPD Germany app tracking failed (${error.kind})`, {
        status: error.status, retryAfterMs: error.retryAfterMs, reason: error.reason,
      });
      throw new TransportError('DPD Germany', 'DPD Germany app request failed');
    }
  }
}
