import { detectCarrierMatch, normalizeTrackingNumber } from '../../core/detection/index.js';
import { IndeterminateError, InvalidInputError } from '../../core/errors/index.js';
import type { CarrierResult } from '../../core/result/index.js';
import { leadingScan } from '../../core/result/unstaged.js';
import { languageStageStatus, type Stage } from '../../core/status/index.js';
import { countryCode } from '../../core/time/index.js';
import { isRecord } from '../../core/types.js';
import { withoutCarrierNote } from '../aliexpress/status.js';
import { RTB56_MAX_BYTES, rtb56Entry, rtb56Scans, rtb56SignedBy, rtb56Text } from '../yypost/rtb56.js';
import { rongdingStage, statusMap } from './status.js';

export const PROVIDER = 'Rongding Supply Chain';
export const CARRIER = 'rongding';
export const RONGDING_MAX_BYTES = RTB56_MAX_BYTES;
// RD, ten digits and HM, the one layout seen.
const NUMBER = /^RD\d{10}HM$/;
const ONWARD = /^[A-Z0-9]{6,40}$/;
// The delivering networks the line was seen handing parcels to, by the name the record gives them in `last_delivery_name`.
const PARTNERS: Readonly<Record<string, string>> = { swiftx: 'swiftx' };

// Cainiao's action for a last mile that sends a parcel back up its own line, which the tracker can give as the
// note in place of the sentence Cainiao writes for it.
const SENT_BACK_ACTION = 'LAST_MILE_EXCEPTION_RETURN_CALLBACK';
const SENT_BACK = 'Returned due to reasons such as (misplaced to the wrong site, damaged, undeliverable, etc.)';

/**
 * A row in the words Cainiao's own tracker shows. On the European line the last mile's rows are Cainiao's steps
 * with the courier's note after them, mostly the step again: "Shipment on the way, Carrier note: Shipment on the
 * way", "Carrier update, Carrier note: …".
 */
function shownRow(row: unknown): unknown {
  if (!isRecord(row)) return row;
  const shown = (value: unknown) => {
    if (typeof value !== 'string') return value;
    const wording = withoutCarrierNote(value);
    return wording === SENT_BACK_ACTION ? SENT_BACK : wording;
  };
  return { ...row, track_description_en: shown(row.track_description_en), track_description: shown(row.track_description) };
}

/** A Rongding waybill, without spaces or hyphens. Anything else is not a number it issues. */
export function normalizeRongdingNumber(raw: string): string {
  const number = typeof raw === 'string' && raw.length <= 64 ? normalizeTrackingNumber(raw) : '';
  if (!NUMBER.test(number)) throw new InvalidInputError(PROVIDER, 'Rongding waybills are RD, ten digits and HM');
  return number;
}

/**
 * The delivering network: a carrier the line hands parcels to whose own rule claims the channel
 * number whole, and that the record's `last_delivery_name` names when it names one.
 */
function partnerOf(onward: string, name: string): string | undefined {
  const detected = onward ? detectCarrierMatch(onward) : undefined;
  if (detected?.confidence !== 'high' || !Object.values(PARTNERS).includes(detected.carrier)) return undefined;
  const key = name.toLowerCase().replace(/[^a-z0-9]/g, '');
  if (!key) return detected.carrier;
  return Object.hasOwn(PARTNERS, key) && PARTNERS[key] === detected.carrier ? detected.carrier : undefined;
}

/**
 * The reply of the `Service.ashx` lookup on the rtb56 tenant Rongding's site links to: an entry
 * per number, with the scans newest first by wall clock. Only the entry whose `server_hawbcode` is
 * the whole number asked is read. The merchant's order reference (`shipper_hawbcode`) and the proof
 * of delivery (`pod_url`) are never read. A bare `null`, which the tenant answers a request that
 * names a referring page, proves nothing.
 */
export function parseRongding(payload: unknown, raw: string): CarrierResult {
  const number = normalizeRongdingNumber(raw);
  if (payload === null) throw new IndeterminateError(PROVIDER, 'Rongding answered the lookup with null');
  const { item, rows } = rtb56Entry(payload, number, PROVIDER);
  // Every row states its offset: the line's own +08:00, at its US gateway too, where its staff in China
  // type them on China's clock as Torbon's and WCXEX's do; SwiftX's copies their hubs' own, and the
  // European line's rows Central Europe's from its gateway on.
  const events = rtb56Scans(rows.map(shownRow), PROVIDER, rongdingStage, { offsets: true, codes: true });
  const latest = events[0]!;
  const staged = leadingScan(events, statusMap);
  const stage = staged?.stage as Stage | undefined;
  const country = countryCode(rtb56Text(item, 'destination_country', PROVIDER, 8));
  const channel = normalizeTrackingNumber(rtb56Text(item, 'channel_hawbcode', PROVIDER, 64));
  const onward = ONWARD.test(channel) && channel !== number ? channel : '';
  const partner = partnerOf(onward, rtb56Text(item, 'last_delivery_name', PROVIDER, 60));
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
