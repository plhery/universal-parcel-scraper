import { DateTime } from 'luxon';
import { isValidS10TrackingNumber, normalizeTrackingNumber } from '../../core/detection/index.js';
import { ChallengeError, IndeterminateError, InvalidInputError, NoHistoryError, NotFoundError, SchemaError } from '../../core/errors/index.js';
import { courierFields } from '../../core/result/courier.js';
import type { CarrierEvent, CarrierResult } from '../../core/result/index.js';
import { languageStageStatus, type Stage } from '../../core/status/index.js';
import { clean } from '../../core/transport/index.js';
import { isRecord } from '../../core/types.js';
import { posIndonesiaStage } from './status.js';

export const PROVIDER = 'Pos Indonesia';
// The browser service's copy of the page's answer; a long history is a few kilobytes.
export const POS_INDONESIA_MAX_BYTES = 256_000;

// A waybill: P, its posting date as YYMMDD, then seven digits, as the `pos-indonesia-1` rule reads it.
const WAYBILL = /^P\d{2}(?:0[1-9]|1[0-2])(?:0[1-9]|[12]\d|3[01])\d{7}$/;
// The older domestic barcode.
const BARCODE = /^\d{11}$/;
const CLOCK = /^(\d{4}-\d{2}-\d{2}) (\d{2}:\d{2}:\d{2})$/;
// The English status the page puts before a scan's Indonesian sentence: `On Shipping | Paket tiba di Hub …`.
const LABELLED = /^([A-Z][A-Za-z]*(?: [A-Za-z]+){0,5}) \| (.+)$/s;
const MAX_ROWS = 500;
const MAX_EVENTS = 100;

/** A number for Pos Indonesia's tracker: a waybill, an older domestic barcode or an S10 item code, Indonesian or inbound. */
export function normalizePosIndonesiaNumber(raw: string): string {
  const number = raw.length <= 64 ? normalizeTrackingNumber(raw).toUpperCase() : '';
  if (WAYBILL.test(number) || BARCODE.test(number) || isValidS10TrackingNumber(number)) return number;
  throw new InvalidInputError(PROVIDER, 'Pos Indonesia numbers are waybills, eleven-digit barcodes or S10 item codes');
}

// Who handled or received the item. Staff come after "oleh" ("by"), with their ID in brackets; after a
// delivery, "diterima oleh" ("received by") names the recipient, then how they relate to the addressee.
const STAFF = /\s*\boleh\s*\([^()]*\)/gi;
const RECIPIENT = /\s*\bditerima\s+oleh\b[\s\S]*$/i;
const NAMED = /\s*\boleh\b[\s\S]*?(?=\s+(?:di|dan|dengan|ke|dari)\b|$)/gi;
// An office's code after its name: its postcode, with a letter and digit for a counter or agent, or four
// digits and a letter for a delivery centre.
const OFFICE_CODE = /(?<=[A-Za-z.)])\s+(?:\d{5}(?:[A-Z]\d?)?|\d{4}[A-Z]\d?)(?=$|[\s,.;)])/g;
// The office a scan names after "di" ("at") or "dari" ("from"), up to what the sentence adds after it.
const PLACE = /\b(?:di|dari)\s+(?:lokasi\s+)?(?!bag\b)(.+?)(?=\s+(?:dengan|dan|oleh)\b|\s+\d{1,2}:\d{2}$|$)/gi;
// The person a delivery names after "diterima oleh", in brackets or before how they relate to the addressee.
const RECEIVER = /\bditerima\s+oleh\s+(?:\(\s*([^()]+?)\s*\)|([^()]+?)\s*(?:\(|$))/i;

// The postman a round's sentence names: assigned to it ("<name> sudah ditugaskan dan paket siap diantar"), given its run
// sheet by a clerk ("DeliveryRunsheet oleh <clerk> … dan diterima oleh <name> (<id>)"), or done with it ("selesai dikirim
// oleh <name> (<id>)", "gagal antar oleh <name> dengan alasan …"). "(PETUGAS POS)", the postman, names nobody.
const POSTMAN = [
  /^([^()|]+?)\s+sudah\s+ditugaskan\s+dan\s+paket\s+siap\s+diantar\b/i,
  /\bDeliveryRunsheet\b[\s\S]*\bditerima\s+oleh\s+([^()]+?)\s*(?:\(|$)/i,
  /\b(?:selesai\s+dikirim|gagal\s+antar)\s+oleh\s+([^()]+?)(?=\s*(?:\(|$)|\s+(?:di|dan|dengan)\b)/i,
];
const PERSON = /^\p{L}[\p{L}\p{M}'’. -]{1,79}$/u;

function postmanOf(description: string): string {
  const sentence = LABELLED.exec(description)?.[2] ?? description;
  const name = clean(POSTMAN.map((pattern) => pattern.exec(sentence)?.[1]).find(Boolean) ?? '', 80);
  return PERSON.test(name) && !/^(?:petugas|kurir)(?:\s+pos)?$/i.test(name) ? name : '';
}

/**
 * A scan's Indonesian sentence as the shared wording rules read it: without the staff member who scanned
 * it, the recipient a delivery names and office codes. The scan's description keeps the whole wording.
 */
export function posIndonesiaWording(content: string): string {
  return clean(content.replace(STAFF, '').replace(RECIPIENT, ' diterima').replace(NAMED, '')
    .replace(OFFICE_CODE, ''), 300).replace(/\s+([,.;:])/g, '$1');
}

// Why an item was not delivered, after "karena" ("because"): "(DI LUAR AREA ANTARAN)" names no office.
const REASON = /\bkarena\b[\s\S]*$/i;

/** The last office a sentence names, its postcode as a part of its own and without the rest of its code. */
function placeOf(sentence: string): string {
  const place = [...sentence.replace(REASON, '').matchAll(PLACE)].at(-1)?.[1] ?? '';
  const office = clean(place.replace(OFFICE_CODE, ''), 120);
  const postcode = [...place.matchAll(OFFICE_CODE)].map(([code]) => /^\s*(\d{5})/.exec(code)?.[1]).find(Boolean);
  return office && postcode ? `${office}, ${postcode}` : office;
}

/** An optional text field; anything but a string is a changed reply. */
function text(row: Record<string, unknown>, key: string, maxLength = 600): string {
  const value = row[key];
  if (value === null || value === undefined) return '';
  if (typeof value !== 'string') throw new SchemaError(PROVIDER, `Pos Indonesia returned an invalid ${key}`);
  return clean(value, maxLength);
}

/**
 * A scan's clock: the scanning office's wall clock, without a zone. Indonesia keeps three and the page
 * names none, so it stays a local time.
 */
function scanClock(row: Record<string, unknown>): string {
  const match = CLOCK.exec(text(row, 'date', 40));
  const local = match ? `${match[1]}T${match[2]}` : '';
  const parsed = DateTime.fromISO(local, { zone: 'UTC' });
  // Luxon rolls 24:00 over to the next day; only a clock that reads back unchanged is kept.
  if (!parsed.isValid || parsed.toFormat("yyyy-MM-dd'T'HH:mm:ss") !== local) {
    throw new SchemaError(PROVIDER, 'Pos Indonesia returned an invalid scan time');
  }
  return local;
}

/** The recipient's name or address, which the page masks in part; a value masked whole says nothing. */
function recipient(reply: Record<string, unknown>, key: string, maxLength: number): string {
  const value = text(reply, key, maxLength);
  return /[\p{L}\d]/u.test(value) ? value : '';
}

interface Scan { readonly key: string; readonly event: CarrierEvent }

function scanOf(row: unknown): Scan {
  if (!isRecord(row)) throw new SchemaError(PROVIDER, 'Pos Indonesia returned an invalid scan');
  const local = scanClock(row);
  const description = text(row, 'description');
  if (!description) throw new SchemaError(PROVIDER, 'Pos Indonesia returned a scan without wording');
  // Newer scans lead with an English status; older ones are the sentence alone.
  const labelled = LABELLED.exec(description);
  const label = labelled?.[1] ?? '';
  const sentence = labelled?.[2] ?? description;
  const location = placeOf(sentence);
  const staged = posIndonesiaStage(label || null, posIndonesiaWording(sentence));
  const event: CarrierEvent = {
    local_time: local,
    ...(location ? { location } : {}),
    description,
    ...(label ? { provider_code: label } : {}),
    ...(staged ? { stage: staged.stage, stage_source: staged.source } : {}),
  };
  return { key: JSON.stringify([local, description]), event };
}

/**
 * The tracking page's answer for one number, as the browser service passes it on: nothing for a number
 * the page holds nothing for, a code for a refused check, or the item's number, product, scans and
 * recipient. The item must be the whole requested number.
 */
export function parsePosIndonesia(reply: unknown, raw: string): CarrierResult {
  const number = normalizePosIndonesiaNumber(raw);
  if (!isRecord(reply)) throw new SchemaError(PROVIDER, 'Pos Indonesia did not return a tracking result');
  if (reply.result === 'none') throw new NotFoundError(PROVIDER);
  if (reply.result === 'code') {
    if (reply.code === 'CAPTCHA_INVALID') throw new ChallengeError(PROVIDER, 'Pos Indonesia refused the verification token');
    throw new IndeterminateError(PROVIDER, 'Pos Indonesia refused the lookup');
  }
  if (reply.result !== 'shipment') throw new SchemaError(PROVIDER, 'Pos Indonesia returned an unreadable tracking result');
  const receipt = text(reply, 'receiptId', 64);
  if (!receipt) throw new SchemaError(PROVIDER, 'Pos Indonesia returned a result without the item’s number');
  if (normalizeTrackingNumber(receipt).toUpperCase() !== number) throw new IndeterminateError(PROVIDER, 'Pos Indonesia answered for another shipment');
  const rows = reply.journey === null || reply.journey === undefined ? [] : reply.journey;
  if (!Array.isArray(rows) || rows.length > MAX_ROWS) throw new SchemaError(PROVIDER, 'Pos Indonesia returned an invalid history');

  const seen = new Set<string>();
  const scans: Array<{ event: CarrierEvent; order: number }> = [];
  rows.forEach((row, order) => {
    const scan = scanOf(row);
    if (seen.has(scan.key)) return;
    seen.add(scan.key);
    scans.push({ event: scan.event, order });
  });
  if (!scans.length) throw new NoHistoryError(PROVIDER);
  // Newest first by wall clock; of scans made the same second, the one the page lists later.
  scans.sort((a, b) => String(b.event.local_time).localeCompare(String(a.event.local_time)) || b.order - a.order);
  const events = scans.map(scan => scan.event);

  const newest = events[0]!;
  const stage = newest.stage as Stage | undefined;
  const signer = stage === 'delivered' ? RECEIVER.exec(newest.description!) : null;
  const signedBy = clean(signer?.[1] ?? signer?.[2] ?? '', 120);
  const service = text(reply, 'product', 120);
  const receiver = recipient(reply, 'receiverName', 160), address = recipient(reply, 'receiverAddress', 300);
  return {
    status: stage ? languageStageStatus(stage) : 'unknown',
    ...(stage ? { current_stage: stage, current_stage_source: newest.stage_source } : {}),
    last_status_text: newest.description!,
    last_update: null,
    last_update_local: newest.local_time,
    expected_delivery: null,
    ...(service ? { service_name: service } : {}),
    ...(signedBy ? { signed_by: signedBy } : {}),
    ...(receiver ? { receiver_name: receiver } : {}),
    ...(address ? { receiver_address: address } : {}),
    ...courierFields(events.map(({ description }) => ({ name: postmanOf(description!) }))),
    events: events.slice(0, MAX_EVENTS),
  };
}
