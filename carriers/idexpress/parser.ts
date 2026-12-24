import { DateTime } from 'luxon';
import { normalizeTrackingNumber } from '../../core/detection/index.js';
import {
  IndeterminateError, InvalidInputError, NoHistoryError, RateLimitedError, SchemaError,
} from '../../core/errors/index.js';
import { courierFields } from '../../core/result/courier.js';
import type { CarrierEvent, CarrierResult } from '../../core/result/index.js';
import { leadingScan } from '../../core/result/unstaged.js';
import { languageStageStatus, type Stage } from '../../core/status/index.js';
import { clean } from '../../core/transport/index.js';
import { isRecord } from '../../core/types.js';
import { idExpressCodeStage, statusMap } from './status.js';

export const PROVIDER = 'ID Express';
// Each scan repeats a few dozen fields; a long history is some tens of kilobytes.
export const IDEXPRESS_MAX_BYTES = 512 * 1024;
// ID, a letter and twelve or thirteen digits, as its waybills are printed.
const NUMBER = /^ID[A-Z]\d{12,13}$/;
const WALL_CLOCK = /^(\d{4}-\d{2}-\d{2}) (\d{2}:\d{2}:\d{2})$/;
/** The zone the adapter reads the clocks in and names in its requests' `Timezone` header. */
export const IDEXPRESS_REQUEST_ZONE = 'GMT+0000';
// Indonesia's western time, which the app shows the clocks in and which has had no daylight saving since 1964.
const SHOWN_ZONE = 'Asia/Jakarta';
// The lookups' generic refusal: "Terdapat kesalahan pada sistem, pastikan input sudah sesuai".
const REFUSED = /pastikan input sudah sesuai/i;
// The check's sentence for a waybill it lists as `invalid`, which the lookup gives as its refusal: "Waybill yang tidak ditampilkan
// berarti sudah selesai dan melewati batas waktu pelacakan…".
const NOT_SHOWN = /waybill yang tidak ditampilkan/i;
const THROTTLED = /too many|too frequent|rate limit|terlalu (?:banyak|sering)/i;
// Seven digits in a row are a phone, not a place or a reason.
const PHONE = /\d(?:[\s().-]?\d){6}/u;
const PHONE_NUMBER = /\+?\d(?:[\s().-]?\d){6,14}/u;
const MAX_RECORDS = 10;
const MAX_ROWS = 500;
const MAX_EVENTS = 100;

/** A waybill for ID Express's tracker, in upper case; anything else is not one it issues. */
export function normalizeIdExpressNumber(raw: string): string {
  const number = raw.length <= 64 ? normalizeTrackingNumber(raw).toUpperCase() : '';
  if (!NUMBER.test(number)) throw new InvalidInputError(PROVIDER, 'ID Express waybills are ID, a letter and twelve or thirteen digits');
  return number;
}

const sameNumber = (value: string, number: string) => normalizeTrackingNumber(value).toUpperCase() === number;

/** Whether a reply is the lookups' generic refusal, which answers unknown waybills and refused phone digits alike. */
export function isIdExpressRefusal(payload: unknown): boolean {
  return isRecord(payload) && typeof payload.message === 'string' && REFUSED.test(payload.message);
}

/** The failure a reply that is neither an answer nor the generic refusal stands for. */
export function idExpressFailure(payload: unknown, status: number): Error {
  const message = isRecord(payload) ? clean(payload.desc || payload.message, 200) : '';
  if (THROTTLED.test(message)) return new RateLimitedError(PROVIDER, undefined, 'ID Express refused more lookups for now');
  if (NOT_SHOWN.test(message)) return idExpressNotShown();
  // A refusal other than its generic one: the route no longer takes the request as sent.
  if (status === 400) return new SchemaError(PROVIDER, 'ID Express refused the lookup’s request');
  return new IndeterminateError(PROVIDER, 'ID Express did not complete the lookup');
}

/** ID Express's answer that it shows nothing under the waybill: one it does not know, or one past its tracking window. */
export function idExpressNotShown(): IndeterminateError {
  return new IndeterminateError(PROVIDER, 'ID Express does not show this waybill', { reason: 'portal_not_found' });
}

/**
 * Where the tracker's waybill check lists the waybill: `valid` for one it shows once the phone
 * digits are given, `invalid` for one it does not know or that finished and passed its tracking
 * window, which its message says alike. Each list holds an entry without a number, which the page
 * skips.
 */
export function parseIdExpressCheck(payload: unknown, number: string): 'valid' | 'invalid' {
  if (!isRecord(payload) || typeof payload.code !== 'number') throw new SchemaError(PROVIDER, 'ID Express returned an invalid waybill check');
  if (payload.code !== 0) throw idExpressFailure(payload, 200);
  const lists = payload.data;
  if (!isRecord(lists)) throw new SchemaError(PROVIDER, 'ID Express returned a waybill check without lists');
  const listsWaybill = (key: 'valid' | 'invalid'): boolean => {
    const entries = lists[key] ?? [];
    if (!Array.isArray(entries) || entries.length > MAX_RECORDS) throw new SchemaError(PROVIDER, 'ID Express returned an invalid waybill check');
    let named = false;
    for (const entry of entries) {
      if (!isRecord(entry)) throw new SchemaError(PROVIDER, 'ID Express returned an invalid waybill check');
      const requested = entry.requestNumber;
      if (requested === undefined || requested === null || requested === '') continue;
      if (typeof requested !== 'string') throw new SchemaError(PROVIDER, 'ID Express returned an invalid waybill check');
      if (!sameNumber(requested, number)) throw new IndeterminateError(PROVIDER, 'ID Express checked another waybill');
      named = true;
    }
    return named;
  };
  const valid = listsWaybill('valid');
  const invalid = listsWaybill('invalid');
  if (valid === invalid) throw new SchemaError(PROVIDER, 'ID Express did not list the waybill in its check once');
  return valid ? 'valid' : 'invalid';
}

/** Any waybill a record or a scan names must be the one asked; one naming none is bound by the one-waybill request. */
function checkIdentity(record: Record<string, unknown>, number: string): void {
  const value = record.waybillNo;
  if (value === null || value === undefined || value === '') return;
  if (typeof value !== 'string') throw new SchemaError(PROVIDER, 'ID Express returned an invalid waybillNo');
  if (!sameNumber(value, number)) throw new IndeterminateError(PROVIDER, 'ID Express answered for another waybill');
}

/**
 * A scan's instant: `recordTime`, the clock the page and the app show, read as UTC. The app,
 * which names no zone, reads it as UTC; the page names its visitor's zone in its `Timezone`
 * header and shows the clock as it comes, so the adapter names UTC (`IDEXPRESS_REQUEST_ZONE`).
 */
function scanInstant(row: Record<string, unknown>): { iso: string; timestamp: number } {
  const match = WALL_CLOCK.exec(typeof row.recordTime === 'string' ? row.recordTime.trim() : '');
  const written = match ? `${match[1]}T${match[2]}` : '';
  const parsed = DateTime.fromISO(written, { zone: 'utc' });
  // Luxon rolls 24:00 over to the next day; only a clock that reads back unchanged is kept.
  const iso = match && parsed.isValid && parsed.toFormat("yyyy-MM-dd'T'HH:mm:ss") === written
    ? parsed.setZone(SHOWN_ZONE).toISO({ suppressMilliseconds: true }) : null;
  if (!iso) throw new SchemaError(PROVIDER, 'ID Express returned an invalid scan time');
  return { iso, timestamp: parsed.toMillis() };
}

/** A place or reason a sentence names, without a phone. */
function named(value: unknown): string {
  const text = clean(value, 100);
  return text && !PHONE.test(text) ? text : '';
}

const joined = (label: string, place: string) => place ? `${label} ${place}` : label;

/**
 * The page's sentence for each operation type it labels, without the people it names: the
 * pickup and delivery couriers and whoever signed.
 */
const SENTENCES: Readonly<Record<string, (row: Record<string, unknown>) => string>> = {
  '67': () => 'Paket belum diserahkan ke pihak IDexpress',
  '00': () => 'Picked Up',
  '28': (row) => joined('Paket telah di dropoff ke', named(row.operationBranchName)),
  '04': (row) => joined('Dikirim ke', named(row.nextLocationName)),
  '05': (row) => joined('Sampai di', named(row.operationBranchName)),
  '09': () => 'Dalam pengiriman',
  '10': () => 'Paket sudah diterima',
  '11': () => 'Paket sudah diterima',
  '16': () => 'Paket retur sudah diterima',
  '17': () => 'Paket retur sudah diterima',
  '18': () => 'Masalah dalam pengiriman',
  '47': () => 'Masalah dalam pengiriman',
  '48': () => 'Masalah dalam pengiriman',
  '49': () => 'Masalah dalam pengiriman',
  '19': () => 'Paket telah terdaftar untuk dikembalikan',
  '20': () => 'Paket sudah dikonfirmasi untuk dikembalikan.',
  '54': (row) => joined('Batal karena', named(row.registerReasonBahasa)),
};

/** The person a scan's `courierName` or `signer` names, and the phone written after the name. */
function person(value: unknown): { name?: string; phone?: string } {
  const text = clean(value, 160);
  const phone = PHONE_NUMBER.exec(text)?.[0].trim();
  const name = clean((phone ? text.replace(phone, ' ') : text).replace(/[()]/g, ' '));
  return { ...(/\p{L}/u.test(name) ? { name } : {}), ...(phone ? { phone } : {}) };
}

/**
 * One scan: its instant, the page's sentence for its operation type, the branch that scanned it
 * and the type as its code. A type the page does not label is shown without a sentence, and is
 * no scan here either.
 */
function projectRow(row: Record<string, unknown>, number: string): { key: string; timestamp: number; event: CarrierEvent; row: Record<string, unknown> } | null {
  checkIdentity(row, number);
  const code = row.operationType;
  if (code === null || code === undefined || code === '') return null;
  if (typeof code !== 'string') throw new SchemaError(PROVIDER, 'ID Express returned an invalid operation type');
  const sentence = SENTENCES[code.trim()];
  if (!sentence) return null;
  const { iso, timestamp } = scanInstant(row);
  const description = sentence(row);
  const location = named(row.operationBranchName);
  const stage = idExpressCodeStage(code.trim()) as Stage;
  const event: CarrierEvent = {
    time: iso,
    description,
    ...(location ? { location } : {}),
    provider_code: code.trim(),
    stage,
    stage_source: 'carrier_map',
  };
  return { key: JSON.stringify([timestamp, code.trim(), description, location]), timestamp, event, row };
}

/**
 * The reply of `attest/web` for one waybill and its phone digits: code 0 with one record per
 * waybill in `data`, as the page reads it, naming it in `waybillNo` and listing its scans in
 * `scanLineVOS`, newest first. A reply without a record is one the page shows as "Detail
 * pelacakan waybill tidak ditemukan".
 */
export function parseIdExpress(payload: unknown, raw: string): CarrierResult {
  const number = normalizeIdExpressNumber(raw);
  if (!isRecord(payload) || typeof payload.code !== 'number') throw new SchemaError(PROVIDER, 'ID Express returned an invalid envelope');
  if (payload.code !== 0) throw idExpressFailure(payload, 200);
  const records = payload.data ?? [];
  if (!Array.isArray(records) || records.length > MAX_RECORDS) throw new SchemaError(PROVIDER, 'ID Express returned invalid records');
  for (const record of records) {
    if (!isRecord(record)) throw new SchemaError(PROVIDER, 'ID Express returned an invalid record');
    checkIdentity(record, number);
  }
  if (records.length > 1) throw new SchemaError(PROVIDER, 'ID Express returned more than one record for the waybill');
  const record = records[0] as Record<string, unknown> | undefined;
  if (!record) throw idExpressNotShown();
  const rows = record.scanLineVOS ?? [];
  if (!Array.isArray(rows)) throw new SchemaError(PROVIDER, 'ID Express returned invalid scans');
  if (rows.length > MAX_ROWS) throw new SchemaError(PROVIDER, 'ID Express returned an oversized history');

  const seen = new Set<string>();
  const scans: { timestamp: number; index: number; event: CarrierEvent; row: Record<string, unknown> }[] = [];
  for (const row of rows) {
    if (!isRecord(row)) throw new SchemaError(PROVIDER, 'ID Express returned an invalid scan');
    const scan = projectRow(row, number);
    if (!scan || seen.has(scan.key)) continue;
    seen.add(scan.key);
    scans.push({ timestamp: scan.timestamp, index: scans.length, event: scan.event, row: scan.row });
  }
  // The digits matched and ID Express lists the waybill, without a scan its page labels.
  if (!scans.length) throw new NoHistoryError(PROVIDER, 'ID Express lists the waybill without a scan to show', { reason: 'listed' });
  // Newest first, as the page lists them; scans at one instant keep the reply's order.
  scans.sort((a, b) => b.timestamp - a.timestamp || a.index - b.index);
  const newestFirst = scans.map(({ event }) => event);
  const newest = newestFirst[0]!;
  // A delivery stands only while no newer scan may have undone it, unless that scan moves nothing (`leadingScan`).
  const staged = leadingScan(newestFirst, statusMap);
  const stage = staged?.stage as Stage | undefined;
  const delivered = stage === 'delivered' ? staged!.time as string : null;
  // The page names the courier in the sentence of the round and who signed in the delivery's; a pickup's courier went to the sender.
  const courier = courierFields(scans.map(({ event, row }) => (event.stage === 'out_for_delivery' || event.stage === 'delivered' ? person(row.courierName) : null)));
  const signer = delivered ? person(scans.find(({ event }) => event.stage === 'delivered')!.row.signer).name : undefined;
  const sender = person(record.senderName).name;
  const receiver = person(record.recipientName).name;
  const town = [named(record.recipientDistrictName), named(record.recipientCityName)].filter(Boolean).join(', ');
  return {
    status: stage ? languageStageStatus(stage) : 'unknown',
    ...(stage ? { current_stage: stage, current_stage_source: staged!.stage_source! } : {}),
    last_status_text: newest.description!,
    last_update: newest.time,
    expected_delivery: null,
    ...(delivered ? { delivered_at: delivered } : {}),
    ...(sender ? { sender_name: sender } : {}),
    ...(receiver ? { receiver_name: receiver } : {}),
    ...(town ? { receiver_address: town } : {}),
    ...(signer ? { signed_by: signer } : {}),
    ...courier,
    events: newestFirst.slice(0, MAX_EVENTS),
    ...(newestFirst.length > MAX_EVENTS ? { history_truncated: true } : {}),
  };
}
