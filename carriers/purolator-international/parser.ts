import { IndeterminateError, InvalidInputError, NotFoundError, SchemaError } from '../../core/errors/index.js';
import type { CarrierEvent, CarrierResult } from '../../core/result/index.js';
import { classifyWording, languageStageStatus, type Stage } from '../../core/status/index.js';
import { furtherAlong } from '../../core/status/progress.js';
import { calendarDay } from '../../core/time/index.js';
import { isRecord } from '../../core/types.js';
import { purolatorInternationalScanStage, purolatorInternationalStatusStage } from './status.js';

export const PROVIDER = 'Purolator International';
// One shipment's answer is a few kilobytes.
export const PUROLATOR_INTERNATIONAL_MAX_BYTES = 512 * 1024;

// A house waybill, a PuroPost number or a courier PIN, as typed in the tracker's box, without spaces.
const NUMBER = /^[A-Z0-9](?:[A-Z0-9-]{4,38})[A-Z0-9]$/;
// "2026-12-06T00:00:00": a scan's day, mostly at midnight, sometimes with the scan's own clock.
const DAY = /^(\d{4})-(\d{2})-(\d{2})(?:T([01]\d|2[0-3]):([0-5]\d)(?::([0-5]\d)(?:\.\d+)?)?)?$/;
// "16:11", the scan's wall clock.
const CLOCK = /^([01]\d|2[0-3]):([0-5]\d)(?::([0-5]\d))?$/;
// The North American zones a scan's clock is named in, by abbreviation.
const OFFSETS: Readonly<Record<string, string>> = {
  NST: '-03:30', NDT: '-02:30', AST: '-04:00', ADT: '-03:00', EST: '-05:00', EDT: '-04:00', CST: '-06:00', CDT: '-05:00',
  MST: '-07:00', MDT: '-06:00', PST: '-08:00', PDT: '-07:00', AKST: '-09:00', AKDT: '-08:00', HST: '-10:00',
};
// Canada Post's tracking page for a PuroPost parcel, with its number after the hash.
const CANADA_POST_LINK = /^https:\/\/www\.canadapost(?:-postescanada)?\.ca\/track-reperage\/[a-z]{2}#\/search\?searchFor=([A-Z0-9]{8,40})$/i;
const MAX_SCANS = 200;

/** A number as the tracker takes it, in capitals and without spaces; anything else is not asked for. */
export function normalizePurolatorInternationalNumber(raw: string): string {
  const number = typeof raw === 'string' && raw.length <= 64 ? raw.replace(/\s+/g, '').toUpperCase() : '';
  if (!NUMBER.test(number)) throw new InvalidInputError(PROVIDER, 'Purolator International takes a waybill, PuroPost number or PIN of 6 to 40 letters and digits');
  return number;
}

const invalid = (message: string): never => { throw new SchemaError(PROVIDER, message); };
const text = (value: unknown, max = 160): string => (typeof value === 'string' || typeof value === 'number'
  ? String(value).replace(/\s+/g, ' ').trim().slice(0, max) : '');
const same = (value: unknown, number: string) => text(value, 64).replace(/\s+/g, '').toUpperCase() === number;

/** A date the service writes, as its day and the clock it carries past midnight; none for an empty value. */
function dateOf(value: unknown): { day: string; clock?: string } | undefined {
  const raw = text(value, 40);
  if (!raw) return undefined;
  const match = DAY.exec(raw);
  const day = match ? calendarDay(Number(match[1]), Number(match[2]), Number(match[3])) : null;
  if (!day) return invalid('Purolator International returned an unreadable date');
  const clock = match![4] ? `${match![4]}:${match![5]}:${match![6] ?? '00'}` : undefined;
  return clock && clock !== '00:00:00' ? { day, clock } : { day };
}
const dayOf = (value: unknown) => dateOf(value)?.day;

/**
 * A scan's time: its day and wall clock, on the offset its zone abbreviation names. A clock
 * without a zone the tracker names stays a wall clock, and a day without a clock a day. Some
 * dates carry the scan's clock with its seconds, which are kept when the minutes agree.
 */
function timeOf(row: Record<string, unknown>): { time: string } | { local_time: string } | null {
  const date = dateOf(row.statusDateLocal);
  if (!date) return null;
  const { day } = date;
  const clock = text(row.statusTimeLocal, 16);
  if (!clock && !date.clock) return { local_time: day };
  const match = clock ? CLOCK.exec(clock) ?? invalid('Purolator International returned an unreadable time') : null;
  const minutes = match ? `${match[1]}:${match[2]}` : date.clock!.slice(0, 5);
  const seconds = match?.[3] ?? (date.clock?.startsWith(minutes) ? date.clock.slice(6) : '00');
  const wall = `${day}T${minutes}:${seconds}`;
  const offset = OFFSETS[text(row.statusTimeZone, 8).toUpperCase()];
  return offset ? { time: `${wall}${offset}` } : { local_time: wall };
}

const instantOrWall = (event: CarrierEvent) => {
  const at = event.time ? Date.parse(event.time) : Number.NaN;
  return Number.isFinite(at) ? new Date(at).toISOString() : event.local_time ?? '';
};

/** The town the shipment goes to, as "TOWN, ON A1A 1A1". */
function destinationOf(value: unknown): string {
  if (!isRecord(value)) return '';
  const town = text(value.city, 80);
  return town ? [[town, text(value.state, 8)].filter(Boolean).join(', '), text(value.zip, 12)].filter(Boolean).join(' ') : '';
}

/** The PuroPost parcel's Canada Post number, from the link the tracker gives to Canada Post's page. */
function canadaPostNumber(payload: Record<string, unknown>, number: string): string {
  const match = CANADA_POST_LINK.exec(text(payload.externalUrl, 300));
  return match ? match[1]!.toUpperCase() : number;
}

/**
 * Reads the quick-track service's answer for one shipment. `hasResult: false`, with no waybill and
 * no scans, is its only not-found; any other answer is read only when its waybill is the whole number
 * asked. Every scan repeats the consignee's name, and `destination` is their town. Charges, references and
 * the proof-of-delivery image stay behind. A PuroPost parcel (`isCanadaPost`) names Canada Post as its delivery partner, under the number
 * the tracker's link to Canada Post's page carries.
 */
export function parsePurolatorInternational(payload: unknown, number: string): CarrierResult {
  if (!isRecord(payload)) return invalid('Purolator International returned an unreadable reply');
  if (payload.hasResult === false) {
    const empty = !text(payload.hwb) && (payload.statuses === null || payload.statuses === undefined
      || (Array.isArray(payload.statuses) && payload.statuses.length === 0));
    if (empty) throw new NotFoundError(PROVIDER, 'Purolator International has no shipment under this number');
    throw new IndeterminateError(PROVIDER, 'Purolator International answered without a result but with shipment data');
  }
  if (payload.hasResult !== true) return invalid('Purolator International returned a reply without its result flag');
  if (!same(payload.hwb, number) && !same(payload.quickTrackShipmentTitle, number)) {
    throw new IndeterminateError(PROVIDER, 'Purolator International did not answer for this number');
  }
  const rows = payload.statuses ?? [];
  if (!Array.isArray(rows)) return invalid('Purolator International returned unreadable scans');
  if (rows.length > MAX_SCANS) return invalid('Purolator International returned too many scans');

  const events: CarrierEvent[] = [];
  for (const row of rows) {
    if (!isRecord(row)) return invalid('Purolator International returned an unreadable scan');
    const description = text(row.status, 200);
    const time = timeOf(row);
    if (!description || !time) continue;
    const location = text(row.location, 120);
    const staged = purolatorInternationalScanStage(description);
    events.push({ ...time, description, ...(location ? { location } : {}),
      ...(staged ? { stage: staged.stage, stage_source: staged.source } : {}) });
  }
  const ordered = events.map((event, index) => ({ event, index, at: instantOrWall(event) }))
    .sort((a, b) => b.at.localeCompare(a.at) || a.index - b.index).map(({ event }) => event);

  const code = text(payload.shipmentTrackingStatus, 40);
  const coded = code ? purolatorInternationalStatusStage(code) : undefined;
  const lead = ordered.find((event) => event.stage);
  const scanned = lead?.stage;
  const summary = text(payload.status, 200) || text(payload.quickTrackLastKnownStatus, 200);
  // The tracker's status bar reads the shipment status; a scan further along, such as one out for delivery, leads.
  const worded = coded || scanned ? null : classifyWording(summary || ordered[0]?.description || '', 'in_transit');
  const stage: Stage = (furtherAlong(coded, scanned) ? scanned : coded) ?? (scanned as Stage | undefined) ?? worded!.stage;
  const stageSource = coded && stage === coded ? 'carrier_map' : lead && stage === scanned ? lead.stage_source! : worded?.source ?? 'carrier_map';
  const delivered = stage === 'delivered';
  const signedBy = delivered ? text(payload.podName, 80) : '';
  const due = dayOf(payload.dueDate);
  const latest = ordered[0];
  const service = text(payload.productCategoryName, 80);
  const consignee = rows.map((row) => (isRecord(row) ? text(row.consigneeName, 120) : '')).find((name) => /\p{L}/u.test(name));
  const destination = destinationOf(payload.destination);
  const puroPost = payload.isCanadaPost === true;
  return {
    status: languageStageStatus(stage),
    current_stage: stage,
    current_stage_source: stageSource,
    ...(code ? { provider_code: code } : {}),
    last_status_text: summary || latest?.description || null,
    last_update: latest?.time ?? null,
    ...(latest && !latest.time && latest.local_time ? { last_update_local: latest.local_time } : {}),
    expected_delivery: !delivered && due ? due : null,
    ...(signedBy ? { signed_by: signedBy } : {}),
    ...(consignee ? { receiver_name: consignee } : {}),
    ...(destination ? { receiver_address: destination } : {}),
    ...(service ? { service_name: service } : {}),
    ...(puroPost ? { destination_country: 'CA', delivery_carrier: 'canada-post', delivery_tracking_number: canadaPostNumber(payload, number) } : {}),
    ...(ordered.length ? {} : { summary_only: true }),
    events: ordered,
  };
}
