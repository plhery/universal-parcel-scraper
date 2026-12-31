import { isAcsVoucherNumber } from '../../core/detection/acsCourier.js';
import { normalizeTrackingNumber } from '../../core/detection/index.js';
import { InvalidInputError, IndeterminateError, NotFoundError, SchemaError } from '../../core/errors/index.js';
import type { CarrierEvent, CarrierResult } from '../../core/result/index.js';
import { lastMovement } from '../../core/result/pickup.js';
import { languageStageStatus, type Stage } from '../../core/status/index.js';
import { onReturnLeg } from '../../core/status/returnLeg.js';
import { clean, cleanScalar } from '../../core/transport/index.js';
import { isRecord } from '../../core/types.js';
import { acsMilestoneStage, acsScanStage, acsSummary, isAcsNotice, isAcsPending, namesSkroutz, startsAcsReturn } from './status.js';

export const PROVIDER = 'ACS Courier';
export const ACS_MAX_BYTES = 512_000;
const MAX_SCANS = 300;
const MAX_EVENTS = 100;
/** ACS's own countries in its directory, Greece and Cyprus. Its partners' offices elsewhere are written in other ways. */
const COUNTRIES: readonly unknown[] = [1, 2];
/** The reply's note for a number ACS does not know, in English and in Greek. */
const NOT_FOUND_NOTES = new Set(['Shipment not found', 'Η αποστολή δεν βρέθηκε']);
/** A naive wall clock, to the second with an optional fraction. */
const CLOCK = /^(\d{4}-\d{2}-\d{2})T(\d{2}:\d{2}(?::\d{2})?)(?:\.\d{1,7})?$/;

/** An ACS voucher number, normalized. */
export function normalizeAcsNumber(raw: string): string {
  const number = normalizeTrackingNumber(raw);
  if (!isAcsVoucherNumber(number)) throw new InvalidInputError(PROVIDER, 'ACS Courier voucher numbers are ten digits');
  return number;
}

/**
 * A scan's or estimate's wall clock, which carries no offset. Pickups and
 * deliveries summarized by day come at midnight exactly, so midnight is a
 * calendar day.
 */
function wallClock(value: unknown): string | null {
  const match = typeof value === 'string' ? CLOCK.exec(value.trim()) : null;
  if (!match) return null;
  const [, day, time] = match as unknown as [string, string, string];
  const seconds = time.length === 5 ? `${time}:00` : time;
  if (Number.isNaN(Date.parse(`${day}T${seconds}Z`))) return null;
  return seconds === '00:00:00' ? day : `${day}T${seconds}`;
}

// The summary statuses for a parcel its recipient has, one back at its sender and one awaiting resolution.
const DELIVERED = 4;
const RETURNED = 7;
const UNRESOLVED = 9;

interface Scan {
  event: CarrierEvent;
  local: string;
  /** The scan's words, without the reason the event adds to a failed delivery. */
  wording: string;
  notice: boolean;
  /** The row's information: on a delivery, who signed for the parcel; on the pickup, who sent it. */
  info: string;
  /** The code of the branch or locker the row is at, which the shortened history leaves out for a locker. */
  code: string;
}

/**
 * The rows of a full history: a branch or hub as `controlPoint` and the scan's
 * wording as `description`. A shortened history puts the wording of its step in
 * `controlPoint` with a `controlPid` and no description, and lists the steps
 * still to come without a date; those are skipped.
 * `info` holds a name on some rows, so it is read only as the reason on a failed
 * delivery, as the signatory on a delivery and as the sender on the pickup.
 */
/** Why a delivery failed, as ACS words it on the scan ("DIFFICULT TO ACCESS AREA"). An e-mail address is not kept. */
function failureReason(info: unknown): string {
  const reason = clean(info, 120);
  return reason.length > 1 && !reason.includes('@') ? reason : '';
}

// The address ends the sentence, which a full stop closes.
const PLACED = /^The shipment was placed at (ACS Locker, .*?)\.?$/i;
const SORTING_HUB = /^At the (\S.*) sorting hub$/i;

function scansOf(rows: readonly unknown[], summaryId: number): Scan[] {
  const scans: Scan[] = [];
  const seen = new Set<string>();
  for (const row of rows) {
    if (!isRecord(row)) throw new SchemaError(PROVIDER, 'ACS Courier returned an invalid scan');
    if (row.controlPointDate === undefined || row.controlPointDate === null) continue;
    const local = wallClock(row.controlPointDate);
    if (!local) throw new SchemaError(PROVIDER, 'ACS Courier returned a scan with an invalid date');
    const description = clean(row.description, 200);
    const point = clean(row.controlPoint, 120);
    const wording = description || point;
    if (!wording) throw new SchemaError(PROVIDER, 'ACS Courier returned a scan without wording');
    // The shortened history names the locker in the row's info, "The shipment was placed at ACS Locker, …", and a sorting hub's city in the wording.
    const location = description ? point : PLACED.exec(clean(row.info, 200))?.[1] ?? SORTING_HUB.exec(point)?.[1] ?? '';
    const milestone = !description && Number.isInteger(row.controlPid) ? row.controlPid as number : undefined;
    const known = acsScanStage(wording) ?? (milestone === undefined ? undefined : acsMilestoneStage(milestone));
    const reason = known === 'failed_attempt' && description ? failureReason(row.info) : '';
    const told = reason ? `${wording} (${reason})` : wording;
    const stage = reason ? acsScanStage(told) ?? known : known;
    const event: CarrierEvent = { local_time: local, description: told, ...(location ? { location } : {}),
      ...(milestone === undefined ? {} : { provider_code: String(milestone) }), ...(stage ? { stage, stage_source: 'carrier_map' } : {}) };
    const key = JSON.stringify(event);
    if (seen.has(key)) continue;
    seen.add(key);
    const info = clean(row.info, 120);
    scans.push({ event, local, wording, notice: isAcsNotice(wording), info: info === '-' ? '' : info, code: clean(row.controlPointCode, 20) });
  }
  // Oldest first, as listed: a notice keeps the stage of the scan before it, and so does a delivery pending without a round.
  let previous: Stage | undefined;
  let back = false;
  for (const { event, wording, notice } of scans) {
    if (notice || (isAcsPending(wording) && previous !== 'out_for_delivery')) {
      Object.assign(event, { stage: previous ?? 'registered', stage_source: 'none' });
    } else if (event.stage) {
      // After the return starts, the scans are the way back, unless the summary says the recipient got the parcel.
      if (back) Object.assign(event, onReturnLeg(event.stage as Stage));
      else if (event.stage === 'delivered' && summaryId === RETURNED) event.stage = 'returned';
      previous = event.stage as Stage;
    }
    back ||= summaryId !== DELIVERED && startsAcsReturn(wording);
  }
  // The history lists scans oldest first; a day without a clock keeps its place.
  return scans.reverse();
}

/** A line that names a locker, without the spaces ACS leaves before some commas. */
const lockerLine = (line: string): string => line.replace(/\s*,\s*/g, ', ');

/**
 * ACS's directory of its branches, shops and lockers: the name, street, and postcode and town of each, by its code. The
 * town is the name without "ACS", as ACS's own messages write it. A locker is also held by the line the shortened history
 * names it with, "ACS Locker, street, town": two at one address share it, and two with other postcodes would leave it empty.
 */
export function parseAcsPoints(payload: unknown): Map<string, string> {
  if (!isRecord(payload) || !Array.isArray(payload.items)) throw new SchemaError(PROVIDER, 'ACS Courier returned an unusable list of points');
  const points = new Map<string, string>();
  for (const row of payload.items) {
    if (!isRecord(row) || !COUNTRIES.includes(row.country)) continue;
    const [, locker = '', place] = /^ACS (Locker )?(.+?),?$/.exec(clean(row.storeDescription, 120)) ?? [];
    const [, street, postcode] = /^(.*[^\s,])[\s,]*,\s*(\d{4,5})$/.exec(clean(row.storeAddress, 200)) ?? [];
    if (!place || !street) continue;
    const point = `ACS ${locker}${place}\n${street}\n${postcode} ${place.replace(/ ?\([^()]*\)$/, '')}`;
    points.set(`${clean(row.stationId, 10)}-${cleanScalar(row.branchId, 10)}`, point);
    if (!locker) continue;
    const line = lockerLine(`ACS Locker, ${street}, ${place}`);
    points.set(line, (points.get(line) ?? point) === point ? point : '');
  }
  return points;
}

/** A parcel, and what the directory holds its pickup point by: a code, or the line that names a locker. */
export interface AcsReading {
  result: CarrierResult;
  point: string;
}

export function parseAcs(payload: unknown, raw: string): CarrierResult {
  return readAcs(payload, raw).result;
}

/**
 * The search reply for one voucher number. The parcel's summary status
 * settles delivered, returned and problem parcels; while it says the parcel
 * is on its way, the newest scan's stage is the current one.
 */
export function readAcs(payload: unknown, raw: string): AcsReading {
  const number = normalizeAcsNumber(raw);
  if (!isRecord(payload) || !Array.isArray(payload.items)) throw new SchemaError(PROVIDER);
  if (payload.items.length !== 1) throw new SchemaError(PROVIDER, 'ACS Courier did not answer for one parcel');
  const item: unknown = payload.items[0];
  if (!isRecord(item) || clean(item.trackingNumber, 40) !== number) {
    throw new SchemaError(PROVIDER, 'ACS Courier answered for a different parcel');
  }
  const rows = item.statusHistory ?? [];
  if (!Array.isArray(rows) || rows.length > MAX_SCANS) throw new SchemaError(PROVIDER, 'ACS Courier returned an invalid history');
  const statusId = item.shipmentStatusId;
  if (!Number.isInteger(statusId) || (statusId as number) < 0) throw new SchemaError(PROVIDER, 'ACS Courier returned a parcel without a status');

  const scans = scansOf(rows, statusId as number);
  if (statusId === 0 && !rows.length) {
    // The search answers every number; one it does not know comes back empty with this note.
    if (NOT_FOUND_NOTES.has(clean(item.notes, 80)) && item.isDelivered !== true && item.isReturned !== true) {
      throw new NotFoundError(PROVIDER);
    }
    throw new IndeterminateError(PROVIDER, 'ACS Courier returned a parcel without a status or history');
  }

  const events = scans.map(({ event }) => event);
  const summary = acsSummary(statusId as number);
  const scansDecide = !summary || summary.scansDecide === true;
  const newest = scans.find(({ notice }) => !notice)?.event;
  // A parcel awaiting resolution is a problem when its newest scan only keeps the stage before it.
  const decides = scansDecide && !(statusId === UNRESOLVED && newest?.stage_source === 'none');
  const stage = (decides ? newest?.stage as Stage | undefined : undefined) ?? summary?.stage;
  // The newest scan words the status when it set it, or when the summary only says the parcel is on its way. A round or
  // delivery on the way back reads as the recipient's, so a summary that settles the stage words it.
  const wayBack = !scansDecide && (newest?.stage === 'returned' || newest?.return_state !== undefined);
  const worded = newest && !wayBack && (newest.stage === stage || (scansDecide && (!newest.stage || !decides))) ? newest.description : undefined;
  const text = worded ?? summary?.wording ?? newest?.description ?? null;

  // The SmartPoint the parcel waits at, or was collected from.
  const delivered = stage === 'delivered' ? events.findIndex(event => event.stage === 'delivered') : -1;
  const collected = delivered >= 0 && lastMovement(events.slice(delivered + 1)) === 'ready_for_pickup';
  const waiting = stage === 'ready_for_pickup' || collected
    ? scans.slice(Math.max(0, delivered)).find(({ event }) => event.stage === 'ready_for_pickup' && event.stage_source === 'carrier_map')
    : undefined;
  const pickup = waiting?.event.location ?? '';
  // The wait's own code: a scan before it has the code of the branch that brings the parcel to the locker.
  const point = waiting?.code || lockerLine(pickup);
  // The delivery's row names who signed for the parcel, masked.
  const signer = stage === 'delivered' ? scans.find(({ event, info }) => event.stage === 'delivered' && info)?.info : undefined;
  // The page writes the sender's name in full beside the pickup, and masked in the reply's `sender`.
  const sender = scans.find(({ event, info }) => event.stage === 'accepted' && /\p{L}/u.test(info) && !/[*@]|\d{6}/.test(info))?.info;
  // The full history's reply fills `recipientName`; the shortened one's masks it whole and has the name's first and last letters in `recipient`.
  const recipient = [item.recipientName, item.recipient].map((name) => clean(name, 120)).find((name) => /\p{L}/u.test(name));
  const address = clean(item.recipientAddress, 200);

  // The estimate is a day; it stops once the parcel waits, arrives or turns back.
  const latestDay = scans[0]?.local.slice(0, 10);
  const estimate = wallClock(item.expectedDeliveryDate)?.slice(0, 10);
  const moving = stage && ['registered', 'accepted', 'in_transit', 'out_for_delivery'].includes(stage);
  const expected = moving && estimate && (!latestDay || estimate >= latestDay) ? estimate : null;

  const result: CarrierResult = {
    status: stage ? languageStageStatus(stage) : 'unknown',
    ...(stage ? { current_stage: stage, current_stage_source: 'carrier_map' } : {}),
    last_status_text: text,
    ...(events.length ? {} : { provider_code: String(statusId), summary_only: true }),
    last_update: null,
    last_update_local: scans[0]?.local ?? null,
    expected_delivery: expected,
    ...(sender ? { sender_name: sender } : {}),
    ...(recipient ? { receiver_name: recipient } : {}),
    ...(address ? { receiver_address: address } : {}),
    ...(signer ? { signed_by: signer } : {}),
    ...(pickup ? { pickup_point: pickup } : {}),
    // The reply gives no number for the parcel at Skroutz.
    ...(scans.some(({ wording }) => namesSkroutz(wording)) ? { delivery_carrier: 'skroutz-last-mile' } : {}),
    events: events.slice(0, MAX_EVENTS),
    ...(events.length > MAX_EVENTS ? { history_truncated: true } : {}),
  };
  return { result, point };
}
