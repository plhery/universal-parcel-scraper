import { DateTime } from 'luxon';
import { isValidS10TrackingNumber } from '../../core/detection/s10.js';
import { IndeterminateError, InvalidInputError, NoHistoryError, NotFoundError, SchemaError } from '../../core/errors/index.js';
import type { CarrierEvent, CarrierResult } from '../../core/result/index.js';
import { languageStageStatus, type Stage } from '../../core/status/index.js';
import { countryCode } from '../../core/time/index.js';
import { clean } from '../../core/transport/text.js';
import { bruneiPostStage } from './status.js';

export const PROVIDER = 'brunei-post';
export const BRUNEI_POST_API = 'https://bn.postglobal.online/Api/api';
export const BRUNEI_POST_PAGE = 'https://bn.postglobal.online/vpo/tracking';
export const BRUNEI_POST_MAX_BYTES = 256 * 1024;
const MAX_EVENTS = 200;

/** The item code as the tracker takes it: a UPU S10 code, uppercased and without spaces. */
export function normalizeBruneiPostNumber(raw: string): string {
  const number = typeof raw === 'string' && raw.length <= 64 ? raw.replace(/\s/g, '').toUpperCase() : '';
  if (!isValidS10TrackingNumber(number)) throw new InvalidInputError(PROVIDER, 'Enter a Brunei Post postal item code');
  return number;
}

const record = (value: unknown): Record<string, unknown> | undefined =>
  value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : undefined;

/** The day's token from the tracker's login reply. */
export function readBruneiPostToken(body: unknown): string {
  const token = record(record(body)?.result)?.Token;
  if (record(body)?.statusCode !== 1 || typeof token !== 'string' || !/^[\w.~+/=-]{16,512}$/.test(token)) {
    throw new SchemaError(PROVIDER, 'Brunei Post did not issue a tracking token');
  }
  return token;
}

/** The people and the country the item names, and who took it once delivered. */
function itemDetails(item: Record<string, unknown>, delivered: boolean): Partial<CarrierResult> {
  const [sender, recipient, address] = [clean(item.Sender, 160), clean(item.Recipient, 160), clean(item.RecipientAddress, 300)];
  const taker = delivered ? clean(item.DeliveredTo, 160) : '';
  const country = countryCode(clean(item.Destination, 80));
  return { ...(sender ? { sender_name: sender } : {}), ...(recipient ? { receiver_name: recipient } : {}),
    ...(address ? { receiver_address: address } : {}), ...(taker ? { signed_by: taker } : {}),
    ...(country ? { destination_country: country } : {}) };
}

/**
 * The item's events, newest first, with its sender's name, its recipient and who took it. The
 * sender's address and the signature image are not read.
 */
export function parseBruneiPostItem(body: unknown, number: string): CarrierResult {
  const reply = record(body);
  if (!reply) throw new SchemaError(PROVIDER, 'Brunei Post answered without an item');
  if (reply.statusCode === 0 && reply.exception === 'NO_INFO_FOR_ITEM') throw new NotFoundError(PROVIDER);
  if (reply.statusCode === 0 && (reply.exception === 'INVALID_TOKEN' || reply.exception === 'NO_TOKEN_PROVIDED')) {
    throw new IndeterminateError(PROVIDER, 'Brunei Post refused its tracking token', { reason: 'session_rejected' });
  }
  const item = record(reply.result);
  if (reply.statusCode !== 1 || !item) throw new SchemaError(PROVIDER, 'Brunei Post answered without an item');
  if (typeof item.ItemCode !== 'string' || item.ItemCode.replace(/\s/g, '').toUpperCase() !== number) {
    throw new IndeterminateError(PROVIDER, 'Brunei Post answered for another item');
  }
  if (!Array.isArray(item.Events)) throw new SchemaError(PROVIDER, 'Brunei Post item has no event list');
  if (item.Events.length > MAX_EVENTS) throw new SchemaError(PROVIDER, 'Brunei Post item has too many events');
  const scans = item.Events.map((value) => {
    const row = record(value);
    const description = typeof row?.Description === 'string' ? row.Description.replace(/\s+/g, ' ').trim() : '';
    // A wall clock without an offset: the office's own, Brunei's or the partner post's.
    const clock = typeof row?.Date === 'string' ? DateTime.fromFormat(row.Date.trim(), 'yyyy-MM-dd HH:mm:ss', { zone: 'utc' }) : undefined;
    if (!description || !clock?.isValid) throw new SchemaError(PROVIDER, 'Invalid Brunei Post event');
    const location = typeof row?.Location === 'string' ? row.Location.replace(/\s+/g, ' ').trim() : '';
    const stage = bruneiPostStage(description);
    const event: CarrierEvent = {
      description, local_time: clock.toFormat("yyyy-MM-dd'T'HH:mm:ss"),
      ...(location ? { location } : {}),
      ...(stage ? { stage: stage.stage, stage_source: stage.source } : {}),
    };
    return { event, stage: stage?.stage };
  }).reverse();
  const latest = scans[0]?.event;
  if (!latest) throw new NoHistoryError(PROVIDER);
  const stage: Stage | undefined = scans.find((scan) => scan.stage)?.stage;
  const source = scans.find((scan) => scan.stage)?.event.stage_source;
  return {
    status: stage ? languageStageStatus(stage) : 'unknown',
    ...(stage ? { current_stage: stage, current_stage_source: source } : {}),
    last_status_text: latest.description, last_update_local: latest.local_time,
    ...itemDetails(item, stage === 'delivered'), events: scans.map((scan) => scan.event),
  };
}
