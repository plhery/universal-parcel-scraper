import { normalizeTrackingNumber } from '../../core/detection/index.js';
import { hasGs1CheckDigit } from '../../core/detection/numericChecksums.js';
import { IndeterminateError, InvalidInputError } from '../../core/errors/index.js';
import type { CarrierResult } from '../../core/result/index.js';
import { leadingScan } from '../../core/result/unstaged.js';
import { languageStageStatus, type Stage } from '../../core/status/index.js';
import { countryCode } from '../../core/time/index.js';
import { RTB56_MAX_BYTES, rtb56Entry, rtb56Scans, rtb56SignedBy, rtb56Text } from '../yypost/rtb56.js';
import { statusMap, ybdStage } from './status.js';

export const PROVIDER = 'Ybd Express';
export const CARRIER = 'ybdexpress';
export const YBD_MAX_BYTES = RTB56_MAX_BYTES;
// The tenant answers ParcelPanel's sample, a JCEX waybill (JCZ, ten digits and DH), the only layout seen; Ybd's
// own numbers have not been seen, so it is asked for any number of letters and digits.
const NUMBER = /^(?=[A-Z]*\d)[A-Z0-9]{6,40}$/;
const ONWARD = /^[A-Z0-9]{6,40}$/;
// Canada Post's sixteen-digit parcel numbers, with their GS1 check digit, which other carriers' lengths share: the
// line to Canada hands its parcels to Canada Post, whose scans the tracker copies.
const CANADA_POST = /^\d{16}$/;

/** A number to ask Ybd's tenant for, without spaces or hyphens. */
export function normalizeYbdNumber(raw: string): string {
  const number = typeof raw === 'string' && raw.length <= 64 ? normalizeTrackingNumber(raw) : '';
  if (!NUMBER.test(number)) throw new InvalidInputError(PROVIDER, 'Ybd Express numbers are 6 to 40 letters and digits');
  return number;
}

/**
 * The reply of the `Service.ashx` lookup on the rtb56 tenant Ybd's site linked: an entry per number, with the
 * scans newest first, each stating its offset. Only the entry whose `server_hawbcode` is the whole number asked
 * is read; the merchant's order reference (`shipper_hawbcode`) and the proof of delivery (`pod_url`) never are.
 * `channel_hawbcode` is the delivering network's number. A bare `null`, which the tenant answers a request that
 * names a referring page, proves nothing.
 */
export function parseYbd(payload: unknown, raw: string): CarrierResult {
  const number = normalizeYbdNumber(raw);
  if (payload === null) throw new IndeterminateError(PROVIDER, 'Ybd Express answered the lookup with null');
  const { item, rows } = rtb56Entry(payload, number, PROVIDER);
  // The line's rows state +08:00, at the airport in Canada too; Canada Post's copies, their own place's offset.
  const events = rtb56Scans(rows, PROVIDER, ybdStage, { offsets: true, codes: true });
  const latest = events[0]!;
  const staged = leadingScan(events, statusMap);
  const stage = staged?.stage as Stage | undefined;
  const country = countryCode(rtb56Text(item, 'destination_country', PROVIDER, 8));
  const channel = normalizeTrackingNumber(rtb56Text(item, 'channel_hawbcode', PROVIDER, 64));
  const onward = ONWARD.test(channel) && channel !== number ? channel : '';
  const partner = country === 'CA' && CANADA_POST.test(onward) && hasGs1CheckDigit(onward) ? 'canada-post' : undefined;
  return {
    status: stage ? languageStageStatus(stage) : 'unknown',
    ...(stage ? { current_stage: stage, current_stage_source: staged!.stage_source } : {}),
    last_status_text: latest.description!,
    last_update: latest.time ?? null,
    ...(latest.local_time ? { last_update_local: latest.local_time } : {}),
    expected_delivery: null,
    ...(country ? { destination_country: country } : {}),
    ...rtb56SignedBy(item, events, stage),
    ...(partner ? { delivery_carrier: partner } : {}),
    ...(onward ? { delivery_tracking_number: onward } : {}),
    events,
  };
}
