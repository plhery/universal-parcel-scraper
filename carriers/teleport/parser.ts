/**
 * Teleport's tracking page at www.teleport.asia/track. The page posts `{tracking_numbers: [numbers]}`, with the header
 * `content-language: en`, to `global-api.teleport.asia/one-teleport-web-composite/api/v1/parcels/tracking`, which
 * answers `{data}` with an entry for each number it holds: the number (`tracking_number`), the origin and destination
 * countries (`origin.country_code`, `destination.country_code`) and the rows, newest first (`status_histories`:
 * `status_code`, `standard_remarks`, `status_at`, `hub.event_location`, `proof_of_delivery`). The page keys each row by
 * its code and remarks (`OK`, `FO-NOT-HOME`) and names it from its status mapping, which puts the hub's name into two
 * of the names; a key the mapping lacks is shown as it is. A number the service does not hold is left out of `data`,
 * and the page lists it as not found. Delivery photos and the origin country are not read.
 */
import { IndeterminateError, InvalidInputError, NoHistoryError, NotFoundError, SchemaError } from '../../core/errors/index.js';
import type { CarrierEvent, CarrierResult } from '../../core/result/index.js';
import { leadingScan } from '../../core/result/unstaged.js';
import { classifyWording, languageStageStatus, type Stage } from '../../core/status/index.js';
import type { CarrierStatusMap } from '../../core/status/statusMap.js';
import { countryCode, epochMillisTime, explicitOffsetTime, EXPLICIT_OFFSET_PATTERN } from '../../core/time/index.js';
import { clean, escapeRegExp } from '../../core/transport/text.js';
import { isRecord } from '../../core/types.js';

export const PROVIDER = 'Teleport';
export const TELEPORT_MAX_BYTES = 1024 * 1024;
const MAX_ROWS = 300;
const MAX_ENTRIES = 10;
// The page shows TNTZ, 14 digits and MY, and Teleport Next Day TNX, eight digits and MY; taken here as one number of
// 5 to 40 letters, digits and hyphens with a digit.
const NUMBER = /^(?=[A-Z-]*\d)[A-Z0-9-]{5,40}$/;
// "2026-03-02T05:40:00", or with a space, without seconds or with a fraction.
const WALL_CLOCK = /^(\d{4}-\d{2}-\d{2})[ T](\d{2}:\d{2})(?::(\d{2})(?:\.\d{1,9})?)?$/;
// A placeholder in a row's name: the hub's name, or an airport code the page never fills.
const PLACEHOLDER = /\{\s*([^}]+?)\s*\}/g;

// The page's status mapping: each row's key, the name the page shows, the remark it shows under the name and the stage
// the row gives. Failed pickups leave the parcel with the shipper; rejections send it back.
const ROWS: readonly (readonly [string, string, string, Stage])[] = [
  ['OC', 'Shipment information received', '', 'registered'],
  ['CO', 'On hold - pending updates from customer care', '', 'exception'],
  ['PA', 'Shipment pending collection', '', 'registered'],
  ['FP-PARCEL-NOT-READY', 'Shipment pickup attempt failed', 'parcel not ready', 'registered'],
  ['FP-VEHICLE-BREAKDOWN', 'Shipment pickup attempt failed', 'vehicle breakdown', 'registered'],
  ['FP-BAD-WEATHER', 'Shipment pickup attempt failed', 'bad weather', 'registered'],
  ['FP-ADDRESS-CLOSED', 'Shipment pickup attempt failed', 'address closed', 'registered'],
  ['FP-SHIPPER-CANCELLED', 'Shipment pickup attempt failed', 'order cancelled', 'exception'],
  ['FP-SHIPPER-UNCONTACTABLE', 'Shipment pickup attempt failed', 'sender uncontactable', 'registered'],
  ['FP-PARCEL-DAMAGED', 'Shipment pickup attempt failed', 'parcel damaged', 'registered'],
  ['FP-BAD-ADDRESS-(FM)', 'Shipment pickup attempt failed', 'address not found', 'registered'],
  ['FP-RESCHEDULED', 'Shipment pickup attempt failed', 'rescheduled', 'registered'],
  ['FP-PARCEL-OVERSIZED', 'Shipment pickup attempt failed', 'oversized shipment', 'registered'],
  ['FP-OUT-OF-TIME', 'Shipment pickup attempt failed', 'out of time', 'registered'],
  ['FP-BAD-LABEL', 'Shipment pickup attempt failed', 'bad label', 'registered'],
  ['FP-IMPROPER-PACKAGING', 'Shipment pickup attempt failed', 'improper packaging', 'registered'],
  ['PU', 'Shipment picked up', '', 'accepted'],
  ['FA', 'Shipment arrived at origin {Hub / Processing Centre name} processing centre', '', 'in_transit'],
  ['AF', 'Shipment arrived at {Hub / Processing Centre name} processing centre', '', 'in_transit'],
  ['OH-FM-HOLD-FORCE-MAJEURE', 'On hold', 'force majeure', 'exception'],
  ['OH-FM-FAILED', 'On hold FM failed', 'pickup failure', 'exception'],
  ['OH-ECC-FAILED', 'On hold', 'export customs failure', 'customs'],
  ['UD-DETAINED-BY-CUSTOMS', 'Customs delay', 'Customs authority detained shipment', 'customs'],
  ['RJ-PROHIBITED-ITEM', 'Failed customs clearance and in progress to return shipment', 'prohibited item', 'returned'],
  ['RJ-IMPROPER-PACKAGING', 'Failed customs clearance and in progress to return shipment', 'improper packaging', 'returned'],
  ['RJ-DG-BATTERY', 'Failed customs clearance and in progress to return shipment', 'battery', 'returned'],
  ['RJ-DG-AEROSOL', 'Failed customs clearance and in progress to return shipment', 'aerosol', 'returned'],
  ['RJ-DG-LIQUID', 'Failed customs clearance and in progress to return shipment', 'liquid', 'returned'],
  ['RJ-DG-GAS', 'Failed customs clearance and in progress to return shipment', 'gas', 'returned'],
  ['RJ-EXTRA-PIECES', 'Failed customs clearance and in progress to return shipment', 'extra pieces', 'returned'],
  ['RJ-DG-LABEL', 'Failed customs clearance and in progress to return shipment', 'DG label', 'returned'],
  ['RJ-UNMANIFESTED', 'Failed customs clearance and in progress to return shipment', 'unmanifested', 'returned'],
  ['RJ-DAMAGED', 'Failed customs clearance and in progress to return shipment', 'damaged', 'returned'],
  ['RJ-VOLUMETRIC-OVERSIZED', 'Failed customs clearance and in progress to return shipment', 'volumetric oversized', 'returned'],
  ['RJ-AT-CTO', 'Failed customs clearance and in progress to return shipment', 'at CTO', 'returned'],
  ['RJ-DG-MAGNETIC', 'Failed customs clearance and in progress to return shipment', 'DG magnetic', 'returned'],
  ['RJ-DAMAGED-EXPORT', 'Failed export customs clearance and in progress to return shipment', 'damaged', 'returned'],
  ['RJ-FM-PROHIBITED-ITEM', 'Failed export customs clearance and in progress to return shipment', 'prohibited item', 'returned'],
  ['CR', 'Shipment export customs clearance completed', '', 'in_transit'],
  ['AP', 'Shipment arrived at origin airport {IATA airport code} for overseas shipment processing', '', 'in_transit'],
  ['CT', 'Shipment in transit', '', 'in_transit'],
  ['CL', 'Shipment arrived at destination airport {IATA airport code}', '', 'in_transit'],
  ['OH-LH-HOLD-FORCE-MAJEURE', 'On hold - force majeure', 'force majeure', 'exception'],
  ['OH-LH-FAILED', 'On Hold - line haul failure', 'line haul failure', 'exception'],
  ['RJ-DAMAGED-IMPORT', 'Failed import customs clearance and in progress to return shipment - damaged', 'damaged', 'returned'],
  ['RJ-ICC-FAIL-PROHIBITED-ITEM', 'Failed import customs clearance and in progress to return shipment', 'prohibited item', 'returned'],
  ['OH-ICC-INSPECTION-CONTROLLABLE-REASONS', 'On Hold - import customs inspection due to controllable reasons', 'import customs inspection due to controllable reasons', 'customs'],
  ['OH-ICC-INSPECTION-UNCONTROLLABLE-REASONS', 'On Hold - import customs inspection due to uncontrollable reasons', 'import customs inspection due to uncontrollable reasons', 'customs'],
  ['OH-ICC-FAILED', 'On Hold - import customs failure', 'import customs failure', 'customs'],
  ['CC', 'Shipment import customs clearance completed', '', 'in_transit'],
  ['CC-IMPORTS', 'Shipment import customs clearance completed', '', 'in_transit'],
  ['GD', 'Shipment picked up by delivery partner', '', 'in_transit'],
  ['GB', 'On Hold', 'pending duty tax payment', 'customs'],
  ['IN', 'On Hold', 'invalid address', 'exception'],
  ['AC', 'Ready for recipient collection', '', 'ready_for_pickup'],
  ['CE', 'On Hold', 'customs recall', 'customs'],
  ['WC', 'With driver', '', 'out_for_delivery'],
  ['FO-OUT-OF-TIME', 'Shipment delivery attempt failed', 'out of time', 'failed_attempt'],
  ['FO-REFUSED-DELIVERY', 'Shipment delivery attempt failed', 'rejected at destination', 'failed_attempt'],
  ['FO-RECIPIENT-RESCHEDULED', 'Shipment delivery attempt failed', 'rescheduled', 'failed_attempt'],
  ['FO-BAD-ADDRESS', 'Shipment delivery attempt failed', 'address not found', 'failed_attempt'],
  ['FO-VEHICLE-BREAKDOWN', 'Shipment delivery attempt failed', 'vehicle breakdown', 'failed_attempt'],
  ['FO-BAD-WEATHER', 'Shipment delivery attempt failed', 'bad weather', 'failed_attempt'],
  ['FO-CLOSED-ON-ARRIVAL', 'Shipment delivery attempt failed', 'address closed', 'failed_attempt'],
  ['FO-RECIPIENT-UNCONTACTABLE', 'Shipment delivery attempt failed', 'recipient uncontactable', 'failed_attempt'],
  ['FO-PARCEL-DAMAGED', 'Shipment delivery attempt failed', 'parcel damaged', 'exception'],
  ['FO-PARCEL-LOST', 'Shipment delivery attempt failed', 'parcel lost', 'exception'],
  ['FO-CUSTOMER-MOVED', 'Shipment delivery attempt failed', 'customer moved', 'failed_attempt'],
  ['FO-NOT-HOME', 'Shipment delivery attempt failed', 'no receiver', 'failed_attempt'],
  ['OH-LM-HOLD-FORCE-MAJEURE', 'On Hold', 'force majeure', 'exception'],
  ['OH-LM-FAILED', 'On Hold', 'delivery failure', 'exception'],
  ['OK', 'Shipment delivered', '', 'delivered'],
  ['OD', 'Order cancelled by shipper', '', 'exception'],
  ['NH', 'Shipment delivery attempt failed', 'no receiver', 'failed_attempt'],
  ['PF-PARCEL-NOT-READY', 'Shipment pickup attempt failed', 'parcel not ready', 'registered'],
  ['PF-VEHICLE-BREAKDOWN', 'Shipment pickup attempt failed', 'vehicle breakdown', 'registered'],
  ['PF-BAD-WEATHER', 'Shipment pickup attempt failed', 'bad weather', 'registered'],
  ['PF-MERCHANT-CLOSED', 'Shipment pickup attempt failed', 'address closed', 'registered'],
  ['PF-SHIPPER-CANCELLED', 'Shipment pickup attempt failed', 'order cancelled', 'exception'],
  ['PF-SHIPPER-UNCONTACTABLE', 'Shipment pickup attempt failed', 'sender uncontactable', 'registered'],
  ['PF-PARCEL-DAMAGED', 'Shipment pickup attempt failed', 'parcel damaged', 'registered'],
  ['PF-BAD-ADDRESS-(FM)', 'Shipment pickup attempt failed', 'address not found', 'registered'],
  ['PF-RESCHEDULED', 'Shipment pickup attempt failed', 'rescheduled', 'registered'],
  ['PF-PARCEL-OVERSIZED', 'Shipment pickup attempt failed', 'oversized shipment', 'registered'],
  ['PF-OUT-OF-TIME', 'Shipment pickup attempt failed', 'out of time', 'registered'],
  ['PF-BAD-LABEL', 'Shipment pickup attempt failed', 'bad label', 'registered'],
  ['PF-IMPROPER-PACKAGING', 'Shipment pickup attempt failed', 'improper packaging', 'registered'],
  ['ND-OUT-OF-TIME', 'Shipment delivery attempt failed', 'out of time', 'failed_attempt'],
  ['ND-REFUSED-DELIVERY', 'Shipment delivery attempt failed', 'rejected at destination', 'failed_attempt'],
  ['ND-RECIPIENT-RESCHEDULED', 'Shipment delivery attempt failed', 'rescheduled', 'failed_attempt'],
  ['ND-BAD-ADDRESS', 'Shipment delivery attempt failed', 'address not found', 'failed_attempt'],
  ['ND-VEHICLE-BREAKDOWN', 'Shipment delivery attempt failed', 'vehicle breakdown', 'failed_attempt'],
  ['ND-BAD-WEATHER', 'Shipment delivery attempt failed', 'bad weather', 'failed_attempt'],
  ['ND-CLOSED-ON-ARRIVAL', 'Shipment delivery attempt failed', 'address closed', 'failed_attempt'],
  ['ND-RECIPIENT-UNCONTACTABLE', 'Shipment delivery attempt failed', 'recipient uncontactable', 'failed_attempt'],
  ['ND-PARCEL-DAMAGED', 'Shipment delivery attempt failed', 'parcel damaged', 'exception'],
  ['ND-PARCEL-LOST', 'Shipment delivery attempt failed', 'parcel lost', 'exception'],
  ['ND-CUSTOMER-MOVED', 'Shipment delivery attempt failed', 'customer moved', 'failed_attempt'],
];

/** The page's name, remark and stage for each row key. */
export const TELEPORT_CODES: ReadonlyMap<string, { name: string; remark: string; stage: Stage }> =
  new Map(ROWS.map(([key, name, remark, stage]) => [key, { name, remark, stage }]));

const STATUS_MAP: CarrierStatusMap = { stage: (code) => (code === null ? undefined : TELEPORT_CODES.get(code)?.stage), gaps: [] };

const text = (value: unknown, max: number) => (typeof value === 'string' ? clean(value, max) : '');
const squeeze = (value: string) => value.toUpperCase().replace(/\s+/gu, '');
/** Whether a name already says its remark as words of their own. */
const says = (name: string, remark: string) => new RegExp(`(?<![\\p{L}\\p{N}])${escapeRegExp(remark)}(?![\\p{L}\\p{N}])`, 'iu').test(name);

/** A Teleport number, upper case and without spaces. */
export function normalizeTeleportNumber(raw: string): string {
  const number = typeof raw === 'string' && raw.length <= 64 ? squeeze(raw) : '';
  if (!NUMBER.test(number)) throw new InvalidInputError(PROVIDER, `${PROVIDER} numbers are 5 to 40 letters, digits and hyphens`);
  return number;
}

/** A row's key as the page makes it: the code, and its remarks after a hyphen, upper case with hyphens for spaces. */
export function teleportRowKey(code: string, remarks: string): string {
  if (!remarks.trim()) return code.trim().toUpperCase();
  return `${code.trim()}-${remarks.trim()}`.replace(/\s*-\s*/g, '-').replace(/\s+/g, '-').toUpperCase();
}

/**
 * A row's clock, as the page reads it with dayjs: an instant when it carries an offset or is a count of milliseconds,
 * else a wall clock, which the page shows as written.
 */
function clockOf(value: unknown): { time: string } | { local_time: string } {
  if (typeof value === 'number') {
    const time = epochMillisTime(value);
    if (time) return { time: time.iso };
  }
  const raw = text(value, 40);
  if (EXPLICIT_OFFSET_PATTERN.test(raw)) {
    const time = explicitOffsetTime(raw);
    if (time) return { time: time.iso };
  }
  const match = WALL_CLOCK.exec(raw);
  const local = match ? `${match[1]}T${match[2]}:${match[3] ?? '00'}` : '';
  const at = Date.parse(`${local}Z`);
  if (!match || Number.isNaN(at) || new Date(at).toISOString().slice(0, 19) !== local) {
    throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid row time`);
  }
  return { local_time: local };
}

/** A row as the page draws it: the mapped name with the hub's name put in, then the remark the page shows under it. */
function rowOf(row: Record<string, unknown>): Omit<CarrierEvent, 'time' | 'local_time'> | undefined {
  const code = text(row.status_code, 60);
  const remarks = text(row.standard_remarks, 200);
  if (!code) return undefined;
  const key = teleportRowKey(code, remarks);
  const mapped = TELEPORT_CODES.get(key);
  if (!mapped) {
    const description = remarks ? `${code}: ${remarks}` : code;
    const worded = classifyWording(description, 'in_transit');
    return { description, provider_code: key, ...(worded.source === 'none' ? {} : { stage: worded.stage, stage_source: worded.source }) };
  }
  let hub = '';
  const name = clean(mapped.name.replace(PLACEHOLDER, (_, field: string) => {
    if (!field.toLowerCase().replace(/[^a-z]/g, '').includes('hub')) return '';
    // The hub's name, read only where the page shows it.
    hub = isRecord(row.hub) ? text(row.hub.event_location, 120) : '';
    return hub;
  }), 300);
  const description = mapped.remark && !says(name, mapped.remark) ? `${name}: ${mapped.remark}` : name;
  return { description, ...(hub ? { location: hub } : {}), provider_code: key, stage: mapped.stage, stage_source: 'carrier_map' };
}

/** The service's answer for one number: its entry's rows newest first. */
export function parseTeleportReply(body: string, raw: string): CarrierResult {
  const number = normalizeTeleportNumber(raw);
  let reply: unknown;
  try {
    reply = JSON.parse(body.replace(/^\s+/, ''));
  } catch {
    throw new SchemaError(PROVIDER, `${PROVIDER} returned a reply that is not its tracking JSON`);
  }
  if (!isRecord(reply)) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid reply`);
  // The service names a request it refuses under `error`.
  if (Array.isArray(reply.error) && reply.error.length) throw new IndeterminateError(PROVIDER, `${PROVIDER} refused the lookup`);
  if (!Array.isArray(reply.data) || reply.data.length > MAX_ENTRIES) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid reply`);
  const entries: unknown[] = reply.data;
  if (entries.some((entry) => !isRecord(entry) || typeof entry.tracking_number !== 'string')) {
    throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid entry`);
  }
  if (!entries.length) throw new NotFoundError(PROVIDER, `${PROVIDER} has no parcel under this number`);
  // The service lists each number it holds under that number.
  const entry = (entries as Record<string, unknown>[]).find((candidate) => squeeze(candidate.tracking_number as string) === number);
  if (!entry) throw new IndeterminateError(PROVIDER, `${PROVIDER} answered for another number`);
  const rows = entry.status_histories ?? [];
  if (!Array.isArray(rows) || rows.length > MAX_ROWS) throw new SchemaError(PROVIDER, `${PROVIDER} returned invalid rows`);

  // Newest first: the page lists the rows in the reply's order and takes the first as the parcel's status.
  const seen = new Set<string>();
  const events: CarrierEvent[] = [];
  for (const row of rows as unknown[]) {
    if (!isRecord(row)) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid row`);
    const drawn = rowOf(row);
    if (!drawn) continue;
    const clock = clockOf(row.status_at);
    const key = JSON.stringify([clock, drawn.provider_code, drawn.description]);
    if (seen.has(key)) continue;
    seen.add(key);
    events.push({ ...clock, ...drawn });
  }
  if (!events.length) throw new NoHistoryError(PROVIDER, undefined, { reason: 'listed' });
  const latest = events[0]!;
  const lead = leadingScan(events, STATUS_MAP);
  const stage = lead?.stage as Stage | undefined;
  const destination = isRecord(entry.destination) ? countryCode(text(entry.destination.country_code, 3)) : null;
  return {
    status: stage ? languageStageStatus(stage) : 'unknown',
    ...(stage ? { current_stage: stage, current_stage_source: lead!.stage_source ?? 'carrier_map' } : {}),
    last_status_text: latest.description!,
    last_update: latest.time ?? null,
    ...(latest.local_time ? { last_update_local: latest.local_time } : {}),
    expected_delivery: null,
    ...(destination ? { destination_country: destination } : {}),
    events,
  };
}
