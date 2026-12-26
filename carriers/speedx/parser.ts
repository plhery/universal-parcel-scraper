import { DateTime, IANAZone } from 'luxon';
import { normalizeTrackingNumber } from '../../core/detection/index.js';
import { ChallengeError, IndeterminateError, InvalidInputError, NotFoundError, SchemaError } from '../../core/errors/index.js';
import type { CarrierEvent, CarrierResult } from '../../core/result/index.js';
import { listsNewestFirst } from '../../core/result/order.js';
import type { ClassifiedStatus } from '../../core/status/index.js';
import { calendarDay, explicitOffsetTime, type ParsedTime } from '../../core/time/index.js';
import { clean, cleanScalar } from '../../core/transport/index.js';
import { isRecord } from '../../core/types.js';
import { speedxPosition, type ShopPosition } from './shop.js';
import { speedxStatus } from './status.js';

const PROVIDER = 'SpeedX';
const MAX_SCANS = 500;
const MAX_NODES = 250_000;
/**
 * A Flight row holding JSON: a hex row id, a colon, then an array, object or
 * string. Flight leaves U+2028 and U+2029 raw inside strings, so only a line
 * feed ends a row.
 */
const JSON_ROW = /^[0-9a-f]{1,8}:([[{"][\s\S]*)$/;
/** A Flight error row: a component that threw while the server rendered it. */
const ERROR_ROW = /^[0-9a-f]{1,8}:E(\{[\s\S]*\})$/;
/** Next's notFound() and redirect() also travel as error rows, and mean the route changed. */
const NEXT_CONTROL = /^(?:NEXT_NOT_FOUND$|NEXT_HTTP_ERROR_FALLBACK;|NEXT_REDIRECT;)/;
const UTC_INSTANT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?Z$/;
const ABSENT = 'No tracking information for';

/** SPX, the three-letter hub, then 12 or 18 digits. The page answers any path, so nothing else is sent. */
export function normalizeSpeedxNumber(raw: string): string {
  const number = raw.length <= 64 ? normalizeTrackingNumber(raw) : '';
  if (!/^SPX[A-Z]{3}(?:\d{12}|\d{18})$/.test(number)) {
    throw new InvalidInputError(PROVIDER, 'SpeedX requires SPX, three letters and 12 or 18 digits');
  }
  return number;
}

/** A string as Flight writes it. `$$` escapes a dollar; any other `$` value is `$undefined` or a reference. */
function flightText(value: string): string | undefined {
  if (value.startsWith('$$')) return value.slice(1);
  return value.startsWith('$') ? undefined : value;
}

/** An optional scalar field; `$undefined` and null are absent, references and objects are not text. */
function field(row: Record<string, unknown>, key: string, maxLength = 500): string {
  const value = row[key];
  if (value === null || value === undefined || value === '$undefined') return '';
  if (typeof value === 'number') return cleanScalar(value, maxLength);
  const text = typeof value === 'string' ? flightText(value) : undefined;
  if (text === undefined) throw new SchemaError(PROVIDER, `SpeedX returned an invalid ${key}`);
  return clean(text, maxLength);
}

/** The digest of an error row; an unreadable one is an empty digest, never a Next signal. */
function errorDigest(json: string): string {
  try {
    const error: unknown = JSON.parse(json);
    return isRecord(error) && typeof error.digest === 'string' ? error.digest : '';
  } catch {
    return '';
  }
}

/**
 * The JSON rows of a React Server Components reply, and the digests of its
 * error rows. Hint, module and text rows are skipped.
 */
export function flightRows(body: string): { rows: unknown[]; failures: string[] } {
  const rows: unknown[] = [];
  const failures: string[] = [];
  for (const line of body.split('\n')) {
    const failure = ERROR_ROW.exec(line)?.[1];
    if (failure !== undefined) {
      failures.push(errorDigest(failure));
      continue;
    }
    const json = JSON_ROW.exec(line)?.[1];
    if (json === undefined) continue;
    try {
      rows.push(JSON.parse(json));
    } catch {
      // A row that is not JSON holds neither a shipment nor its absence.
    }
  }
  return { rows, failures };
}

/** The text an element renders: its children's strings and nested elements, never its other props. */
function childText(node: unknown, depth = 0): string {
  if (depth > 32) return '';
  if (typeof node === 'string') return flightText(node) ?? '';
  if (!Array.isArray(node)) return '';
  if (node[0] === '$' && node.length === 4) return isRecord(node[3]) ? childText(node[3].children, depth + 1) : '';
  return node.map((child) => childText(child, depth + 1)).join(' ');
}

/**
 * The tracking view's `data` objects, the numbers the page's absence sentence
 * names, whether the route tree names the requested number as its segment
 * (`["id", number, "d"]`) or another one, and whether a view lacks its number
 * or its events.
 * Every page also carries Next's generic 404 template, which says nothing
 * about the number and is not read.
 */
function scanRows(rows: unknown[], number: string): {
  shipments: Record<string, unknown>[]; absent: string[]; routed: boolean; elsewhere: boolean; partial: boolean;
} {
  const shipments = new Map<string, Record<string, unknown>>();
  const absent = new Set<string>();
  let routed = false;
  let elsewhere = false;
  let partial = false;
  const stack: unknown[] = [...rows];
  for (let visited = 0; stack.length; visited += 1) {
    if (visited > MAX_NODES) throw new SchemaError(PROVIDER, 'SpeedX returned an oversized page');
    const node = stack.pop();
    if (Array.isArray(node)) {
      if (node.length === 3 && node[1] === number && typeof node[0] === 'string' && typeof node[2] === 'string') routed = true;
      else if (node.length === 3 && node[0] === 'id' && typeof node[1] === 'string' && typeof node[2] === 'string') elsewhere = true;
      const props = node[0] === '$' && node.length === 4 && isRecord(node[3]) ? node[3] : null;
      const children = props?.children;
      if (Array.isArray(children) && typeof children[0] === 'string' && clean(children[0]) === ABSENT) {
        const named = /^No tracking information for (\S+) is available at this time\b/.exec(clean(childText(children), 2_000))?.[1];
        if (!named) throw new SchemaError(PROVIDER, 'SpeedX changed its unknown-number message');
        absent.add(named);
      }
      for (const child of node) stack.push(child);
    } else if (isRecord(node)) {
      if (isRecord(node.data) && 'trackingNumber' in node.data && 'events' in node.data) {
        shipments.set(JSON.stringify(node.data), node.data);
      } else if (isRecord(node.data) && ('trackingNumber' in node.data || 'events' in node.data)) {
        partial = true;
      }
      for (const child of Object.values(node)) stack.push(child);
    }
  }
  return { shipments: [...shipments.values()], absent: [...absent], routed, elsewhere, partial };
}

interface Scan { event: CarrierEvent & { time: string; description: string }; timestamp: number; status?: ClassifiedStatus; leftAt?: string }

// Where a delivery's note says the parcel was left, "Position: Front door". "Meet customer" is the recipient in person.
const LEFT_AT = /^Position:\s*(?!\s|Meet customer\b)(.+)$/i;

// The drop at a parcelshop (57204) carries the same note, for where the driver stood at the shop: no place of the parcel
// for its recipient, who asks the shop, and each new one would make another wording of one scan.
const AT_THE_SHOP = /^Position:/i;

// The stages a scan of the trip back to the shipper would otherwise take.
const RETURN_TRIP: ReadonlySet<string> = new Set(['accepted', 'in_transit', 'out_for_delivery', 'ready_for_pickup', 'delivered']);

/** The scan's UTC instant, written in the zone the page shows it in when that zone is a real one. */
function scanTime(row: Record<string, unknown>): ParsedTime {
  const ts = field(row, 'ts', 64);
  const instant = UTC_INSTANT.test(ts) ? explicitOffsetTime(ts) : null;
  if (!instant) throw new SchemaError(PROVIDER, 'SpeedX returned a scan without a UTC time');
  const zone = field(row, 'timeZone', 64);
  if (!IANAZone.isValidZone(zone)) return instant;
  return { iso: DateTime.fromMillis(instant.timestamp, { zone }).toISO({ suppressMilliseconds: true })!, timestamp: instant.timestamp };
}

function projectScan(row: unknown): { id: string; scan: Scan } {
  if (!isRecord(row)) throw new SchemaError(PROVIDER, 'SpeedX returned an invalid scan');
  const time = scanTime(row);
  const code = field(row, 'eventCode', 16);
  const status = speedxStatus(code, field(row, 'category', 64));
  // The page prints the wording, then the scan's note; a delivery's note says
  // where the parcel was left.
  const delivered = status?.stage === 'delivered';
  const wording = field(row, 'eventDescription');
  const supplement = field(row, 'eventSupplementalInfo');
  const note = code === '57204' && AT_THE_SHOP.test(supplement) ? '' : supplement;
  const description = wording ? [wording, note].filter(Boolean).join('. ') : field(row, 'description') || (delivered ? 'Delivered' : '');
  if (!description) throw new SchemaError(PROVIDER, 'SpeedX returned a scan without wording');
  // The town of the scan. Postcodes and references are never read, and coordinates only at a parcelshop
  // (`shopPosition`): a delivery's are the recipient's door.
  const location = field(row, 'location', 200) || [field(row, 'city', 100), field(row, 'state', 20)].filter(Boolean).join(', ');
  const event = { time: time.iso, description, ...(location ? { location } : {}), ...(code ? { provider_code: code } : {}),
    ...(status ? { stage: status.stage, stage_source: 'carrier_map' } : {}) };
  const leftAt = delivered ? LEFT_AT.exec(note)?.[1] : undefined;
  return { id: field(row, 'eventId', 128), scan: { event, timestamp: time.timestamp, ...(status ? { status } : {}), ...(leftAt ? { leftAt } : {}) } };
}

// A day, alone or at UTC midnight, as a date is serialized; Flight writes a Date as "$D" and its ISO form.
const ESTIMATE = /^(?:\$D)?(\d{4})-(\d{2})-(\d{2})(?:T00:00:00(?:\.000)?Z)?$/;

// The day a failed delivery's note says it is tried again: "Redelivery is Scheduled on March 21, 2026".
const REDELIVERY = /\bRedelivery is Scheduled on ([A-Z][a-z]+ \d{1,2}, \d{4})\b/i;

/** The day the last failed delivery is tried again, until the round that follows it. */
function redeliveryDay(scans: readonly Scan[]): string | null {
  const last = scans.find(({ status }) => status && status.stage !== 'in_transit');
  const day = last?.status?.stage === 'failed_attempt' ? REDELIVERY.exec(last.event.description)?.[1] : undefined;
  const date = day ? DateTime.fromFormat(day, 'MMMM d, yyyy', { zone: 'UTC', locale: 'en-US' }) : null;
  return date?.isValid ? date.toISODate() : null;
}

/** The day of the view's delivery estimate, `edd`; any other form, an instant included, is none. */
function estimatedDay(value: unknown): string | null {
  const match = typeof value === 'string' ? ESTIMATE.exec(value.trim()) : null;
  return match ? calendarDay(Number(match[1]), Number(match[2]), Number(match[3])) : null;
}

// The parcelshop's own scans: Waiting for collection and Self picked up. The driver's drop before them (57204) has the
// driver's position, metres away.
const SHOP_SCANS: ReadonlySet<string> = new Set(['57701', '57702']);

/** The parcelshop's position, as the newest of its own scans gives it, for a parcel that waits there or was collected. */
function shopPosition(rows: readonly unknown[], stage: string | undefined): ShopPosition | undefined {
  if (stage !== 'ready_for_pickup' && stage !== 'delivered') return undefined;
  const scans = rows.filter((row): row is Record<string, unknown> => isRecord(row) && SHOP_SCANS.has(field(row, 'eventCode', 16)))
    .sort((left, right) => field(right, 'ts', 64).localeCompare(field(left, 'ts', 64)));
  return scans[0] && speedxPosition(scans[0].latitude, scans[0].longitude);
}

/** The result of `readSpeedx` alone. */
export function parseSpeedx(body: string, contentType: string | null, raw: string): CarrierResult {
  return readSpeedx(body, contentType, raw).result;
}

/**
 * The RSC reply of `tracking.speedx.io/{number}`: the shipment view's `data`
 * object, bound to the requested number, or the page's absence sentence
 * naming it. Its recipient address is the recipient's town and state; the
 * references and proof of delivery in the same object are never read.
 * `shop` is where the parcelshop that holds the parcel is.
 */
export function readSpeedx(body: string, contentType: string | null, raw: string): { result: CarrierResult; shop?: ShopPosition } {
  const number = normalizeSpeedxNumber(raw);
  if (!body.trim()) throw new IndeterminateError(PROVIDER, 'SpeedX returned an empty tracking reply');
  const type = (contentType ?? '').toLowerCase();
  if (type.includes('text/html') || /^\s*</.test(body)) {
    throw new ChallengeError(PROVIDER, 'SpeedX answered with a web page instead of tracking data');
  }
  if (!type.includes('text/x-component')) throw new SchemaError(PROVIDER, 'SpeedX returned an unexpected tracking reply');
  const { rows, failures } = flightRows(body);
  const { shipments, absent, routed, elsewhere, partial } = scanRows(rows, number);
  if (absent.length && (shipments.length || absent.some((named) => named !== number))) {
    throw new SchemaError(PROVIDER, 'SpeedX answered for a different number');
  }
  if (!shipments.length) {
    if (absent.length) throw new NotFoundError(PROVIDER);
    // A component that threw on the server leaves an error row where the view
    // would be. A failed side component never hides a view that did render.
    if (failures.some((digest) => NEXT_CONTROL.test(digest))) throw new SchemaError(PROVIDER, 'SpeedX redirected or dropped its tracking page');
    if (failures.length) throw new IndeterminateError(PROVIDER, 'SpeedX could not render the tracking page');
    // In short spells SpeedX serves the number's page with neither the view nor
    // the unknown-number sentence, and the same parcel answers in full minutes
    // later: no data yet, not a changed page.
    if (routed && !partial) throw new IndeterminateError(PROVIDER, 'SpeedX served the tracking page without the shipment view');
    // Which page came instead stays in the reason: a view without its number or events, a route for
    // another number, or neither.
    throw new SchemaError(PROVIDER, 'SpeedX returned no tracking data', {
      reason: partial ? 'view_incomplete' : elsewhere ? 'other_route' : 'unrouted' });
  }
  if (shipments.length > 1) throw new SchemaError(PROVIDER, 'SpeedX returned several shipments');
  const data = shipments[0]!;
  if (data.trackingNumber !== number) throw new SchemaError(PROVIDER, 'SpeedX returned a different shipment');
  if (!Array.isArray(data.events) || data.events.length > MAX_SCANS) throw new SchemaError(PROVIDER, 'SpeedX returned an invalid history');
  if (!data.events.length) throw new IndeterminateError(PROVIDER, 'SpeedX returned no scans for the shipment');

  const seen = new Set<string>();
  const scans: Scan[] = [];
  for (const row of data.events as unknown[]) {
    const { id, scan } = projectScan(row);
    const key = id || JSON.stringify(scan.event);
    if (seen.has(key)) continue;
    seen.add(key);
    scans.push(scan);
  }
  // The page lists scans newest first. Instants order them; equal ones keep the page's order.
  if (listsNewestFirst(scans.map(({ event }) => event)) === false) scans.reverse();
  scans.sort((left, right) => right.timestamp - left.timestamp);
  // The label (50001) names a SpeedX facility, most often the one in New Jersey. With the pickup booked or made in another
  // town, or the first scan after the label in one, the parcel starts there and wasn't where its label says.
  let first = scans.find(({ event }) => event.location && (event.provider_code === '51001' || event.provider_code === '51005'));
  for (let index = scans.length - 1; index >= 0; index--) {
    const { event } = scans[index]!;
    if (event.provider_code !== '50001') continue;
    first ??= scans.slice(0, index).reverse().find((scan) => scan.event.location && scan.event.provider_code !== '50001');
    if (first && event.location !== first.event.location) delete event.location;
  }
  // The round's drop at a parcelshop (Delivered to PUDO) comes minutes before the shop's "Waiting for collection",
  // which says the parcel can be collected: with the shop's scan after it, the drop is a notice on the round, a
  // night's delay note (57409) between the round and the drop or not.
  const waiting = scans.find(({ event }) => event.provider_code === '57701');
  for (const { event, timestamp } of scans) {
    if (waiting && event.provider_code === '57204' && timestamp <= waiting.timestamp) Object.assign(event, { stage: 'out_for_delivery', stage_source: 'none' });
  }
  // From the return to the shipper (57303, filed under LAST_MILE_RETURNS), the scans are the trip back: SpeedX books
  // the collection from the parcelshop under the shipper's pickup code (51005) and moves the parcel under its usual
  // codes, so a pickup, a move or a delivery among them is the return under way.
  let returning = false;
  for (let index = scans.length - 1; index >= 0; index--) {
    const scan = scans[index]!;
    if (scan.status?.stage === 'returned') returning = true;
    else if (returning && scan.status && RETURN_TRIP.has(scan.status.stage)) {
      scan.status = { status: 'exception', stage: 'returned' };
      Object.assign(scan.event, { stage: 'returned' });
    }
  }
  // SpeedX can enter a delivery days late, and until then writes its nightly delay note (57409): one dated after the
  // delivery is a notice on a delivered parcel.
  const handed = scans.find(({ status }) => status?.stage === 'delivered');
  const afterwards = handed ? scans.slice(0, scans.indexOf(handed)) : [];
  const settled = afterwards.length > 0 && afterwards.every(({ event }) => event.provider_code === '57409');
  if (settled) for (const { event } of afterwards) Object.assign(event, { stage: 'delivered', stage_source: 'none' });
  const newest = settled ? handed! : scans[0]!;
  const current = newest.status;
  // The country of the recipient's postcode, which the page's proof-of-delivery check uses.
  const country = field(data, 'country', 8);
  const address = field(data, 'recipientAddress', 200);
  const shop = shopPosition(data.events, current?.stage);
  const merchant = field(data, 'customerName', 120);
  const result: CarrierResult = {
    status: current?.status ?? 'unknown',
    ...(current ? { current_stage: current.stage, current_stage_source: 'carrier_map' } : {}),
    last_status_text: newest.event.description,
    last_update: newest.event.time,
    expected_delivery: current?.stage === 'delivered' || current?.stage === 'returned' ? null : redeliveryDay(scans) ?? estimatedDay(data.edd),
    ...(current?.stage === 'delivered' ? { delivered_at: newest.event.time } : {}),
    ...(/^[A-Z]{2}$/.test(country) ? { destination_country: country } : {}),
    ...(address ? { receiver_address: address } : {}),
    ...(merchant ? { sender_name: merchant } : {}),
    ...(current?.stage === 'delivered' && newest.leftAt ? { delivery_note: newest.leftAt } : {}),
    events: scans.slice(0, 100).map((scan) => scan.event),
  };
  return shop ? { result, shop } : { result };
}
