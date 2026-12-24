import { normalizeTrackingNumber } from '../../core/detection/index.js';
import { IndeterminateError, InvalidInputError } from '../../core/errors/index.js';
import type { CarrierResult } from '../../core/result/index.js';
import { leadingScan } from '../../core/result/unstaged.js';
import { languageStageStatus, type Stage } from '../../core/status/index.js';
import { countryCode } from '../../core/time/index.js';
import { isRecord } from '../../core/types.js';
import { withoutGofoSupportLine } from '../gofo/support.js';
import { RTB56_MAX_BYTES, rtb56Entry, rtb56Scans, rtb56SignedBy, rtb56Text } from '../yypost/rtb56.js';
import { statusMap, zhennaStage } from './status.js';

export const PROVIDER = 'Zhenna Supply Chain';
export const CARRIER = 'zhenna';
export const ZHENNA_MAX_BYTES = RTB56_MAX_BYTES;
// ZN and twelve digits, the one layout seen.
const NUMBER = /^ZN\d{12}$/;
const ONWARD = /^[A-Z0-9]{6,40}$/;
// GOFO's delivered row ends with where the parcel was left, as in "Delivered, Door/Yard.", not with who fetched it or
// whom it went to.
const LEFT_AT = /^Delivered, (?!signed\b|individual picked up|to )([^.,]{2,60})(?:\.|$)/i;

/** A Zhenna waybill, without spaces or hyphens. Anything else is not a number it issues. */
export function normalizeZhennaNumber(raw: string): string {
  const number = typeof raw === 'string' && raw.length <= 64 ? normalizeTrackingNumber(raw) : '';
  if (!NUMBER.test(number)) throw new InvalidInputError(PROVIDER, 'Zhenna waybills are ZN and twelve digits');
  return number;
}

/** A scan without the support line GOFO appends to some of its scans, naming GOFO's phone and email. */
function withoutSupportLine(row: unknown): unknown {
  if (!isRecord(row)) return row;
  const wording = (key: string) => withoutGofoSupportLine(rtb56Text(row, key, PROVIDER, 1000));
  return { ...row, track_description_en: wording('track_description_en'), track_description: wording('track_description') };
}

/**
 * The reply of the `Service.ashx` lookup on the rtb56 tenant Zhenna's site searches: an entry per number, with the
 * scans newest first by wall clock. Only the entry whose `server_hawbcode` is the whole number asked is read; the
 * merchant's order reference (`shipper_hawbcode`) and the proof of delivery (`pod_url`) never are. A bare `null`,
 * which the platform answers a request that names a referring page, proves nothing.
 */
export function parseZhenna(payload: unknown, raw: string): CarrierResult {
  const number = normalizeZhennaNumber(raw);
  if (payload === null) throw new IndeterminateError(PROVIDER, 'Zhenna answered the lookup with null');
  const { item, rows } = rtb56Entry(payload, number, PROVIDER);
  // The line's rows state +08:00 and get their instants; GOFO's copies in the United States state no offset and keep
  // their wall clocks.
  const events = rtb56Scans(rows.map(withoutSupportLine), PROVIDER, zhennaStage, { offsets: true, codes: true });
  const latest = events[0]!;
  const staged = leadingScan(events, statusMap);
  const stage = staged?.stage as Stage | undefined;
  const country = countryCode(rtb56Text(item, 'destination_country', PROVIDER, 8));
  const origin = countryCode(rtb56Text(item, 'origin_country', PROVIDER, 8));
  const channel = normalizeTrackingNumber(rtb56Text(item, 'channel_hawbcode', PROVIDER, 64));
  const onward = ONWARD.test(channel) && channel !== number ? channel : '';
  const left = stage === 'delivered' ? LEFT_AT.exec(latest.description!)?.[1] : undefined;
  return {
    status: stage ? languageStageStatus(stage) : 'unknown',
    ...(stage ? { current_stage: stage, current_stage_source: staged!.stage_source } : {}),
    last_status_text: latest.description!,
    last_update: latest.time ?? null,
    ...(latest.local_time ? { last_update_local: latest.local_time } : {}),
    expected_delivery: null,
    ...(origin ? { origin_country: origin } : {}),
    ...(country ? { destination_country: country } : {}),
    ...rtb56SignedBy(item, events, stage),
    ...(left ? { delivery_note: left } : {}),
    ...(onward ? { delivery_tracking_number: onward } : {}),
    events,
  };
}
