/**
 * The reply of the lookup behind the tracking page on smxcc.com. `AWBList` holds one entry: the waybill, the recipient
 * and the sender, the destination, and the scans newest first, each a code (`Status`), its wording (`Remarks`), a place
 * and a clock without a zone. A waybill Safe Move Express does not hold comes back as an entry with every field empty,
 * which the page reports as not found.
 */
import { DateTime } from 'luxon';
import { normalizeTrackingNumber } from '../../core/detection/index.js';
import { IndeterminateError, InvalidInputError, NoHistoryError, NotFoundError, SchemaError } from '../../core/errors/index.js';
import type { CarrierEvent, CarrierResult } from '../../core/result/index.js';
import { languageStageStatus, type Stage } from '../../core/status/index.js';
import { countryCode } from '../../core/time/index.js';
import { clean } from '../../core/transport/index.js';
import { isRecord } from '../../core/types.js';
import { safeMoveStage } from './status.js';

export const PROVIDER = 'Safe Move Express';
// A long history is a few kilobytes.
export const SAFE_MOVE_MAX_BYTES = 256 * 1024;
// The page takes any number. A waybill was seen as LK and six digits; others may open with another country's letters.
const NUMBER = /^(?=[A-Z0-9]*\d{5})[A-Z0-9]{6,20}$/;
const CODE = /^[A-Z][A-Z0-9]{0,15}$/;
// What the scans give in place of a town, the hub before the round and the recipient's door after it: neither says where that is.
const UNPLACED = /^(?:DELIVERY HUB|CONSIGNEE['’]?S ADDRESS)$/i;
const MAX_ROWS = 300;

/** A waybill as the tracking page sends it. */
export function normalizeSafeMoveNumber(raw: string): string {
  const number = raw.length <= 64 ? normalizeTrackingNumber(raw) : '';
  if (!NUMBER.test(number)) throw new InvalidInputError(PROVIDER, 'Safe Move Express waybills are six to twenty letters and digits');
  return number;
}

/** An optional text field; anything but a string is a changed reply. */
function text(row: Record<string, unknown>, key: string, maxLength = 300): string {
  const value = row[key];
  if (value === null || value === undefined) return '';
  if (typeof value !== 'string') throw new SchemaError(PROVIDER, `Safe Move Express returned an invalid ${key}`);
  return clean(value, maxLength);
}

/** One scan, on the wall clock of its place as the reply names no zone, and who took the parcel at it. */
function projectScan(row: unknown): { event: CarrierEvent; deliveredTo: string } {
  if (!isRecord(row)) throw new SchemaError(PROVIDER, 'Safe Move Express returned an invalid scan');
  const code = text(row, 'Status', 16);
  const description = text(row, 'Remarks');
  if ((code && !CODE.test(code)) || !description) throw new SchemaError(PROVIDER, 'Safe Move Express returned an invalid scan');
  const local = `${text(row, 'Transdate', 16)}T${text(row, 'TransTime', 16)}:00`;
  // Luxon rolls 24:00 over to the next day; only a clock that reads back unchanged is kept.
  const parsed = DateTime.fromISO(local, { zone: 'UTC' });
  if (!parsed.isValid || parsed.toFormat("yyyy-MM-dd'T'HH:mm:ss") !== local) throw new SchemaError(PROVIDER, 'Safe Move Express returned an invalid scan time');
  const location = text(row, 'Location', 120);
  const staged = safeMoveStage(code, description);
  const event: CarrierEvent = {
    local_time: local,
    ...(location && !UNPLACED.test(location) ? { location } : {}),
    description,
    ...(code ? { provider_code: code } : {}),
    ...(staged ? { stage: staged.stage, stage_source: staged.source } : {}),
  };
  return { event, deliveredTo: text(row, 'DeliveredTo', 160) };
}

export function parseSafeMove(payload: unknown, raw: string): CarrierResult {
  const number = normalizeSafeMoveNumber(raw);
  if (!isRecord(payload) || !Array.isArray(payload.AWBList) || !payload.AWBList.every(isRecord)) {
    throw new SchemaError(PROVIDER, 'Safe Move Express returned an invalid envelope');
  }
  if (payload.code !== '1') throw new IndeterminateError(PROVIDER, 'Safe Move Express did not complete the lookup');
  const list = payload.AWBList as Record<string, unknown>[];
  if (list.length !== 1) throw new SchemaError(PROVIDER, 'Safe Move Express did not return one waybill');
  const item = list[0]!;
  const rows = item.trackList ?? [];
  if (!Array.isArray(rows)) throw new SchemaError(PROVIDER, 'Safe Move Express returned invalid scans');
  const answered = normalizeTrackingNumber(text(item, 'AWBNo', 64));
  const consignee = text(item, 'Consignee', 160);
  if (!answered && !consignee && !rows.length) throw new NotFoundError(PROVIDER);
  if (answered !== number) throw new IndeterminateError(PROVIDER, 'Safe Move Express answered for another waybill');
  if (!rows.length) throw new NoHistoryError(PROVIDER, 'Safe Move Express has no scans for the waybill yet', { reason: 'listed' });
  if (rows.length > MAX_ROWS) throw new SchemaError(PROVIDER, 'Safe Move Express returned an oversized history');

  const listed = rows.map(projectScan);
  // Newest first, as the lookup lists them; an oldest-first reply is turned round.
  const scans = listed[0]!.event.local_time! < listed.at(-1)!.event.local_time! ? listed.reverse() : listed;
  const events = scans.map(({ event }) => event);
  const newest = events[0]!;
  // The shipment's details can reach the courier after the parcel did: they do not take a moving parcel back.
  const current = scans.find(({ event }) => event.stage && event.stage !== 'registered') ?? scans.find(({ event }) => event.stage);
  const stage = current?.event.stage as Stage | undefined;
  const signedBy = stage === 'delivered' ? current!.deliveredTo : '';
  const sender = text(item, 'Shipper', 160);
  const country = countryCode(text(item, 'ConsigneeCountry', 80));
  return {
    status: stage ? languageStageStatus(stage) : 'unknown',
    ...(stage ? { current_stage: stage, current_stage_source: current!.event.stage_source } : {}),
    last_status_text: newest.description!,
    last_update: null,
    last_update_local: newest.local_time,
    expected_delivery: null,
    ...(country ? { destination_country: country } : {}),
    ...(sender ? { sender_name: sender } : {}),
    ...(consignee ? { receiver_name: consignee } : {}),
    ...(signedBy ? { signed_by: signedBy } : {}),
    events,
  };
}
