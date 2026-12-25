import { normalizeTrackingNumber } from '../../core/detection/index.js';
import { InvalidInputError } from '../../core/errors/index.js';
import type { CarrierResult } from '../../core/result/index.js';
import { leadingScan } from '../../core/result/unstaged.js';
import { languageStageStatus, type Stage } from '../../core/status/index.js';
import { countryCode } from '../../core/time/index.js';
import { RTB56_MAX_BYTES, rtb56Entry, rtb56Scans, rtb56SignedBy, rtb56Text } from '../yypost/rtb56.js';
import { sfydStage, statusMap } from './status.js';

export const PROVIDER = 'SFYD Express';
export const CARRIER = 'sfyd-express';
export const SFYD_MAX_BYTES = RTB56_MAX_BYTES;
// SFYD and digits; the public waybill has eleven, the first two its year.
const NUMBER = /^SFYD\d{8,14}$/;
const ONWARD = /^[A-Z0-9]{6,40}$/;
// The delivering network's record of the order's data, which SFYD copies without a place or an offset. On the line to
// the United Kingdom its digits are Royal Mail's, to the second, and Royal Mail states them in the UK's offset: on
// China's clock, where the scans around it are, it came eight hours before Royal Mail's own row of it.
const PRE_ADVICE = /^pre-advice$/i;
const UK_ZONE = 'Europe/London';

/** An SFYD Express waybill, without spaces or hyphens. Anything else is not a number it issues. */
export function normalizeSfydNumber(raw: string): string {
  const number = typeof raw === 'string' && raw.length <= 64 ? normalizeTrackingNumber(raw) : '';
  if (!NUMBER.test(number)) throw new InvalidInputError(PROVIDER, 'SFYD Express waybills are SFYD and digits');
  return number;
}

/**
 * The reply of SFYD's `Service.ashx` lookup on the rtb56 platform: an entry
 * per number, with the scans newest first. Only the entry whose
 * `server_hawbcode` is the whole number asked is read; the merchant's order
 * reference never is. `channel_hawbcode` is the delivering network's number
 * once the line gives one.
 */
export function parseSfyd(payload: unknown, raw: string, readAt = Date.now()): CarrierResult {
  const number = normalizeSfydNumber(raw);
  const { item, rows } = rtb56Entry(payload, number, PROVIDER);
  const country = countryCode(rtb56Text(item, 'destination_country', PROVIDER, 8));
  // SFYD's own scans state +08:00 and the delivering network's state nothing, so offsets follow the scan's place.
  const events = rtb56Scans(rows, PROVIDER, sfydStage, { offsets: true, codes: true, ...(country === 'GB'
    ? { zone: { name: UK_ZONE, readAt, dates: (row) => PRE_ADVICE.test(rtb56Text(row, 'track_description_en', PROVIDER)) } } : {}) });
  const latest = events[0]!;
  const staged = leadingScan(events, statusMap);
  const stage = staged?.stage as Stage | undefined;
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
