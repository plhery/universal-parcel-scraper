import { normalizeTrackingNumber } from '../../core/detection/index.js';
import { InvalidInputError } from '../../core/errors/index.js';
import type { CarrierResult } from '../../core/result/index.js';
import { leadingScan } from '../../core/result/unstaged.js';
import { languageStageStatus, type Stage } from '../../core/status/index.js';
import { countryCode } from '../../core/time/index.js';
import { isRecord } from '../../core/types.js';
import { RTB56_MAX_BYTES, rtb56Entry, rtb56Scans, rtb56SignedBy, rtb56Text } from '../yypost/rtb56.js';
import { statusMap, yituStage } from './status.js';

export const PROVIDER = 'YITU';
export const CARRIER = 'yitu';
export const YITU_MAX_BYTES = RTB56_MAX_BYTES;
// Y, digits and T; the public waybill has twelve digits.
const NUMBER = /^Y\d{10,14}T$/;
const ONWARD = /^[A-Z0-9]{6,40}$/;

/**
 * Whether a row states an offset other than China's, on digits that are then UTC's: YWE's order record came
 * with -05:00 on the digits of the instant YWE's own tracker gives it, and the order data with +00:00.
 */
function utcDigits(row: Record<string, unknown>): boolean {
  const offset = rtb56Text(row, 'gmt_offset', PROVIDER, 16);
  return /^[+-]\d{2}:\d{2}$/.test(offset) && offset !== '+08:00';
}

/** A YITU waybill, without spaces or hyphens. Anything else is not a number it issues. */
export function normalizeYituNumber(raw: string): string {
  const number = typeof raw === 'string' && raw.length <= 64 ? normalizeTrackingNumber(raw) : '';
  if (!NUMBER.test(number)) throw new InvalidInputError(PROVIDER, 'YITU waybills are Y, digits and T');
  return number;
}

/**
 * The reply of YITU's `Service.ashx` lookup on the rtb56 platform: an entry
 * per number, with the scans newest first. Only the entry whose
 * `server_hawbcode` is the whole number asked is read; the merchant's order
 * reference never is. `signatory_name` is who took a delivered parcel, and
 * `channel_hawbcode` the delivering network's number once the line gives one.
 */
export function parseYitu(payload: unknown, raw: string): CarrierResult {
  const number = normalizeYituNumber(raw);
  const { item, rows } = rtb56Entry(payload, number, PROVIDER);
  // Rows stating China's offset keep their wall clocks: the delivering carrier's at the destination state it too.
  const read = rows.map((row) => (isRecord(row) && utcDigits(row) ? { ...row, gmt_offset: '+00:00' } : row));
  const events = rtb56Scans(read, PROVIDER, yituStage, { offsets: utcDigits, codes: true });
  const latest = events[0]!;
  const staged = leadingScan(events, statusMap);
  const stage = staged?.stage as Stage | undefined;
  const country = countryCode(rtb56Text(item, 'destination_country', PROVIDER, 8));
  const onward = normalizeTrackingNumber(rtb56Text(item, 'channel_hawbcode', PROVIDER, 64));
  return {
    status: stage ? languageStageStatus(stage) : 'unknown',
    ...(stage ? { current_stage: stage, current_stage_source: staged!.stage_source } : {}),
    last_status_text: latest.description!,
    last_update: latest.time ?? null,
    ...(latest.local_time ? { last_update_local: latest.local_time } : {}),
    expected_delivery: null,
    ...(country ? { destination_country: country } : {}),
    ...rtb56SignedBy(item, events, stage),
    ...(ONWARD.test(onward) && onward !== number ? { delivery_tracking_number: onward } : {}),
    events,
  };
}
