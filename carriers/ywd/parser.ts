import { DateTime } from 'luxon';
import { detectCarrierMatch, normalizeTrackingNumber } from '../../core/detection/index.js';
import { InvalidInputError } from '../../core/errors/index.js';
import type { CarrierEvent, CarrierResult } from '../../core/result/index.js';
import { leadingScan } from '../../core/result/unstaged.js';
import { languageStageStatus, type Stage } from '../../core/status/index.js';
import { countryCode, countryTimeZone, firstOccurrence } from '../../core/time/index.js';
import { RTB56_MAX_BYTES, rtb56Entry, rtb56Scans, rtb56SignedBy, rtb56Text } from '../yypost/rtb56.js';
import { statusMap, ywdStage } from './status.js';

export const PROVIDER = 'YWD';
export const CARRIER = 'ywd';
export const YWD_MAX_BYTES = RTB56_MAX_BYTES;
// YT, digits and YT; the public waybill has fourteen digits, the first four its year. Its other
// waybills are YWD, twelve digits and HQ, and DW, twelve digits and CN.
const NUMBER = /^(?:YT\d{10,16}YT|YWD\d{12}HQ|DW\d{12}CN)$/;
const ONWARD = /^[A-Z0-9]{6,40}$/;
// The row that gives the delivering network's number when the reply's own field stays empty.
const LAST_MILE = /^last mile tracking number: ?([a-z0-9]{6,40})$/i;
// The networks the line was seen handing parcels to, which their own rules claim whole.
const PARTNERS: ReadonlySet<string> = new Set(['swiftx']);

/** A YWD waybill, without spaces or hyphens. Anything else is not a number it issues. */
export function normalizeYwdNumber(raw: string): string {
  const number = typeof raw === 'string' && raw.length <= 64 ? normalizeTrackingNumber(raw) : '';
  if (!NUMBER.test(number)) throw new InvalidInputError(PROVIDER, 'YWD waybills are YT, digits and YT, or twelve digits between YWD and HQ or DW and CN');
  return number;
}

/**
 * The scans without the copies on Beijing's clock: the line's French partner's scans can come twice, on the destination's
 * clock and again on China's, with nothing to tell them apart. A row whose wording another row gives earlier by exactly
 * the hours between the two clocks is that scan again.
 */
function withoutBeijingCopies(events: CarrierEvent[], country: string | null): CarrierEvent[] {
  const zone = country ? countryTimeZone(country) : null;
  if (!zone) return events;
  const key = (event: CarrierEvent, local: string | undefined) => JSON.stringify([event.description, event.location ?? '', local]);
  const given = new Set(events.map((event) => key(event, event.local_time)));
  return events.filter((event) => {
    const beijing = firstOccurrence(DateTime.fromISO(event.local_time ?? '', { zone: 'Asia/Shanghai' }));
    if (!beijing.isValid) return true;
    const there = beijing.setZone(zone).toFormat("yyyy-MM-dd'T'HH:mm:ss");
    return there === event.local_time || !given.has(key(event, there));
  });
}

/**
 * The reply of YWD's `Service.ashx` lookup on the rtb56 platform: an entry
 * per number, with the scans newest first. Only the entry whose
 * `server_hawbcode` is the whole number asked is read; the merchant's order
 * reference never is. `channel_hawbcode` is the delivering network's number
 * once the line gives one, there or in a row.
 */
export function parseYwd(payload: unknown, raw: string): CarrierResult {
  const number = normalizeYwdNumber(raw);
  const { item, rows } = rtb56Entry(payload, number, PROVIDER);
  // Every row states +08:00, the scans at the destination too, so rows keep their wall clocks.
  const country = countryCode(rtb56Text(item, 'destination_country', PROVIDER, 8));
  const events = withoutBeijingCopies(rtb56Scans(rows, PROVIDER, ywdStage, { offsets: false, codes: true }), country);
  const latest = events[0]!;
  const staged = leadingScan(events, statusMap);
  const stage = staged?.stage as Stage | undefined;
  const onward = normalizeTrackingNumber(rtb56Text(item, 'channel_hawbcode', PROVIDER, 64))
    || normalizeTrackingNumber(events.map((event) => LAST_MILE.exec(event.description ?? '')?.[1] ?? '').find(Boolean) ?? '');
  const handedTo = ONWARD.test(onward) && onward !== number ? onward : '';
  const detected = handedTo ? detectCarrierMatch(handedTo) : undefined;
  const partner = detected?.confidence === 'high' && PARTNERS.has(detected.carrier) ? detected.carrier : undefined;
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
    ...(handedTo ? { delivery_tracking_number: handedTo } : {}),
    events,
  };
}
