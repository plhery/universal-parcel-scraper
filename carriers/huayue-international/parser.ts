import { normalizeTrackingNumber } from '../../core/detection/index.js';
import { InvalidInputError } from '../../core/errors/index.js';
import type { CarrierResult } from '../../core/result/index.js';
import { leadingScan } from '../../core/result/unstaged.js';
import { languageStageStatus, type Stage } from '../../core/status/index.js';
import { countryCode } from '../../core/time/index.js';
import { RTB56_MAX_BYTES, rtb56Entry, rtb56Scans, rtb56SignedBy, rtb56Text } from '../yypost/rtb56.js';
import { HUAYUE_INTERNATIONAL_MAP, huayueInternationalStage } from './status.js';

export const PROVIDER = 'Huayue International';
export const CARRIER = 'huayue-international';
export const HUAYUE_INTERNATIONAL_MAX_BYTES = RTB56_MAX_BYTES;
// No Huayue International number has been seen, so any waybill-like number is asked: letters and digits, with a digit.
const NUMBER = /^(?=[A-Z]*\d)[A-Z0-9]{6,40}$/;
const ONWARD = /^[A-Z0-9]{6,40}$/;

/** A number Huayue International's lookup can be asked for, without spaces or hyphens. */
export function normalizeHuayueInternationalNumber(raw: string): string {
  const number = typeof raw === 'string' && raw.length <= 64 ? normalizeTrackingNumber(raw) : '';
  if (!NUMBER.test(number)) throw new InvalidInputError(PROVIDER, 'Huayue International numbers are six to forty letters and digits');
  return number;
}

/**
 * The reply of Huayue International's `Service.ashx` lookup on the rtb56 platform: an entry per number, with
 * the scans newest first. Only the entry whose `server_hawbcode` is the whole number asked is read;
 * the merchant's reference and the proof of delivery never are. No Huayue International record has been seen,
 * so the found layout is the platform's, every scan keeps its wall clock whatever offset it states, and
 * `channel_hawbcode` is read as the delivering network's number without naming the network.
 */
export function parseHuayueInternational(payload: unknown, raw: string): CarrierResult {
  const number = normalizeHuayueInternationalNumber(raw);
  const { item, rows } = rtb56Entry(payload, number, PROVIDER);
  const events = rtb56Scans(rows, PROVIDER, huayueInternationalStage, { offsets: false });
  const latest = events[0]!;
  const staged = leadingScan(events, HUAYUE_INTERNATIONAL_MAP);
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
