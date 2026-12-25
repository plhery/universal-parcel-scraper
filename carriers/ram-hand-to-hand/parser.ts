import { DateTime } from 'luxon';
import { normalizeTrackingNumber } from '../../core/detection/index.js';
import { IndeterminateError, InvalidInputError, NoHistoryError, NotFoundError, SchemaError } from '../../core/errors/index.js';
import type { CarrierEvent, CarrierResult } from '../../core/result/index.js';
import { withoutInternalRows } from '../../core/result/internalRows.js';
import { languageStageStatus, type Stage } from '../../core/status/index.js';
import { readReturnLeg } from '../../core/status/returnLeg.js';
import { clean } from '../../core/transport/index.js';
import { isRecord } from '../../core/types.js';
import { RAM_RECEIVER, RAM_RETURN, ramStage } from './status.js';

export const PROVIDER = 'RAM Hand-to-Hand Couriers';
// A long history is a few kilobytes.
export const RAM_MAX_BYTES = 256 * 1024;
// Waybills such as RAM and eight digits, and shorter references of letters and digits. The
// lookup answers for anything, and cuts the number it echoes to thirty characters.
const NUMBER = /^(?=[A-Z]*\d)[A-Z0-9]{6,30}$/;
const CLOCK = /^\d{2}:\d{2}$/;
// The only line of a reply for a number RAM does not know.
const NOT_FOUND = /^no tracking found\.?$/i;
const MAX_ROWS = 500;
const MAX_EVENTS = 100;

/** A number for RAM's tracker, in upper case as the lookup echoes it; anything else is not one RAM issues. */
export function normalizeRamNumber(raw: string): string {
  const number = raw.length <= 64 ? normalizeTrackingNumber(raw) : '';
  if (!NUMBER.test(number)) throw new InvalidInputError(PROVIDER, 'RAM waybills are six to thirty letters and digits');
  return number;
}

/** An optional text field; anything but a string is a changed reply. */
function text(row: Record<string, unknown>, key: string, maxLength = 300): string {
  const value = row[key];
  if (value === null || value === undefined) return '';
  if (typeof value !== 'string') throw new SchemaError(PROVIDER, `RAM returned an invalid ${key}`);
  return clean(value, maxLength);
}

// The person's name in "RECEIVED BY SAMPLE PERSON", up to a note after it.
const SIGNER = /\b(?:RECEIVED|SIGNED)\s+BY\b[\s:]*(.+?)(?: - .*)?$/i;
const EMAIL = /^[^\s@]+@[^\s@]+\.[a-z]{2,}$/i;
// A road leg names both ends; the scan happened where it left from or arrived.
const DEPARTURE = /^(DEPARTED BY [A-Z]+ TO .+?) FROM (.+)$/;
const ARRIVAL = /^(ARRIVED BY [A-Z]+ FROM .+?) TO (.+)$/;
// The tracker's capitalized wording, then IN and the place of the scan.
const PLACED = /^([A-Z]+(?: [A-Z]+)*?) IN (\S.*)$/;
// The line that ends the way out, with the waybill of the way back, and the mark each line after it carries.
const CLOSED = /^CLOSED IN (\S.*), RETURN TO SENDER ON [A-Z0-9]+$/;
const ON_RETURN = /\s*\(Returned on [A-Z0-9]+\)[\s.]*$/i;
// A collection's line names who asked for it, then the premises, which are the sender's address.
const COLLECTION_PREMISES = /^(COLLECTION REQUESTED BY [^(]*[^(\s])\s*\([^()]*\)$/;
const COLLECTION = /^COLLECTION REQUESTED BY (.+)$/;
// The proof of delivery's own way through RAM's offices, hours or days after the delivery it proves.
const PROOF_FILED = /^POD (?:CAPTURED|RETURNED)\b/i;
// RAM's word for the sender's premises and the platform a shop books RAM through, which name no place.
const NO_PLACE = /^(?:client site|bob go)$/i;

/**
 * A line of the tracker as a scan's wording and place: the place after `IN`
 * or at the scanning end of a road leg moves to the location, and the line
 * keeps what follows it, such as a reason, a staff note or who took the
 * parcel, which is given apart too. The premises of a collection's sender and
 * the waybill of a return are left out.
 */
export function ramLine(raw: string): { description: string; location?: string; signer?: string } {
  const line = clean(raw, 2000).replace(ON_RETURN, '').replace(/[\s.]+$/, '').replace(COLLECTION_PREMISES, '$1');
  const closed = CLOSED.exec(line)?.[1];
  if (closed) return { description: RAM_RETURN, ...(NO_PLACE.test(closed) ? {} : { location: clean(closed, 120) }) };
  const receiver = RAM_RECEIVER.exec(line)?.[0] ?? '';
  const [head = '', ...details] = line.slice(0, line.length - receiver.length).split(' - ')
    .map((part) => part.trim().replace(/[\s.]+$/, ''));
  const road = DEPARTURE.exec(head) ?? ARRIVAL.exec(head);
  const placed = road ? null : PLACED.exec(head);
  const wording = road?.[1] ?? placed?.[1] ?? head;
  const place = clean(road?.[2] ?? placed?.[2], 120);
  const said = [wording, ...details.filter((detail) => detail && !EMAIL.test(detail))].join(' - ');
  const description = clean(said ? said + receiver : receiver.replace(/^[^A-Za-z]+/, ''), 500);
  const signer = clean(SIGNER.exec(receiver)?.[1], 120).replace(/[\s,;:.\-–]+$/, '');
  return { description, ...(place && !NO_PLACE.test(place) ? { location: place } : {}), ...(signer ? { signer } : {}) };
}

/**
 * A scan's wall clock, from its day's `d MMMM yyyy` heading and its `HH:mm`
 * time. The reply names no zone, so the clock stays local.
 */
function wallClock(date: string, time: string): string {
  const day = DateTime.fromFormat(date, 'd MMMM yyyy', { zone: 'UTC', locale: 'en' });
  const local = day.isValid && CLOCK.test(time) ? `${day.toFormat('yyyy-MM-dd')}T${time}:00` : '';
  // Parsing in UTC checks the calendar digits only; the wall clock keeps no offset.
  if (!local || DateTime.fromISO(local, { zone: 'UTC' }).toFormat("yyyy-MM-dd'T'HH:mm:ss") !== local) {
    throw new SchemaError(PROVIDER, 'RAM returned an invalid scan time');
  }
  return local;
}

/** The tracker's lines, oldest first, with the not-found lines counted apart. */
function lines(groups: unknown[]): { scans: { local: string; said: string }[]; unknown: number } {
  const scans: { local: string; said: string }[] = [];
  let unknown = 0;
  let rows = 0;
  for (const group of groups) {
    if (!isRecord(group) || !Array.isArray(group.events)) throw new SchemaError(PROVIDER, 'RAM returned an invalid day of scans');
    const date = text(group, 'date', 40);
    let previous = '';
    for (const row of group.events) {
      rows += 1;
      if (rows > MAX_ROWS) throw new SchemaError(PROVIDER, 'RAM returned an oversized history');
      if (!isRecord(row)) throw new SchemaError(PROVIDER, 'RAM returned an invalid scan');
      const said = text(row, 'description', 2000);
      if (!said) throw new SchemaError(PROVIDER, 'RAM returned a scan without wording');
      if (NOT_FOUND.test(said)) {
        unknown += 1;
        previous = '';
        continue;
      }
      const local = wallClock(date, text(row, 'time', 16));
      // The page shows a run of the same line on one day once, at its last time: one per parcel of the waybill.
      if (said === previous) {
        scans.at(-1)!.local = local;
        continue;
      }
      previous = said;
      scans.push({ local, said });
    }
  }
  return { scans, unknown };
}

/**
 * The reply of the tracking page's `/api/track/{number}`: the number, the
 * sender's reference and the scans grouped by day, oldest first. An unknown
 * number gets HTTP 200 and one `NO TRACKING FOUND` line, which the page
 * reports as not found. The reply must echo the whole number asked.
 */
export function parseRam(payload: unknown, raw: string): CarrierResult {
  const number = normalizeRamNumber(raw);
  if (!isRecord(payload) || typeof payload.waybillNo !== 'string' || !Array.isArray(payload.groups)) {
    throw new SchemaError(PROVIDER, 'RAM returned an invalid reply');
  }
  if (clean(payload.waybillNo, 64).toUpperCase() !== number) throw new IndeterminateError(PROVIDER, 'RAM answered for another waybill');
  const { scans, unknown } = lines(payload.groups);
  if (!scans.length) {
    if (unknown) throw new NotFoundError(PROVIDER);
    throw new NoHistoryError(PROVIDER);
  }

  // A waybill consigned with a collection asked for waits at the sender's: the courier has yet to collect it.
  const collected = scans.some(({ said }) => /^collection requested by /i.test(said));
  const seen = new Set<string>();
  const read: CarrierEvent[] = [];
  let signedBy: string | undefined;
  let sender: string | undefined;
  // Newest first; the stable sort keeps the reply's order, turned round, within a minute.
  for (const { local, said } of scans.reverse().sort((left, right) => right.local.localeCompare(left.local))) {
    const { description, location, signer } = ramLine(said);
    const key = JSON.stringify([local, description, location]);
    if (!description || seen.has(key)) continue;
    seen.add(key);
    const staged = ramStage(description);
    if (staged?.stage === 'delivered') signedBy ??= signer;
    const requester = COLLECTION.exec(description)?.[1];
    if (requester && !NO_PLACE.test(requester)) sender ??= requester;
    read.push({
      local_time: local,
      ...(location ? { location } : {}),
      description,
      ...(staged ? { stage: collected && description === 'CONSIGNED' && !ON_RETURN.test(said) ? 'registered' : staged.stage, stage_source: staged.source } : {}),
    });
  }
  const events = withoutInternalRows(read, (event) => PROOF_FILED.test(event.description!));
  if (!events.length) throw new NoHistoryError(PROVIDER);
  // The scans after a waybill closed for its return are the way back, and its delivery is to the sender.
  readReturnLeg(events, (event) => event.description === RAM_RETURN);

  const scanned = events.find((event) => event.stage);
  const stage = scanned?.stage as Stage | undefined;
  // A message or a call can be noted after the outcome: the outcome stays the status line.
  const shown = stage === 'delivered' || stage === 'returned' ? scanned! : events[0]!;
  return {
    status: stage ? languageStageStatus(stage) : 'unknown',
    ...(stage ? { current_stage: stage, current_stage_source: scanned!.stage_source! } : {}),
    last_status_text: shown.description!,
    last_update: null,
    last_update_local: shown.local_time,
    expected_delivery: null,
    ...(sender ? { sender_name: sender } : {}),
    ...(stage === 'delivered' && signedBy ? { signed_by: signedBy } : {}),
    events: events.slice(0, MAX_EVENTS),
    ...(events.length > MAX_EVENTS ? { history_truncated: true } : {}),
  };
}
