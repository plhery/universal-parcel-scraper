import { normalizeTrackingNumber } from '../../core/detection/index.js';
import { InvalidInputError } from '../../core/errors/index.js';
import type { CarrierResult } from '../../core/result/index.js';
import { leadingScan } from '../../core/result/unstaged.js';
import { languageStageStatus, type Stage } from '../../core/status/index.js';
import { countryCode } from '../../core/time/index.js';
import { gofoScanZone } from '../gofo/clock.js';
import { dateWallClocks } from '../gzyl/gofo-rows.js';
import { RTB56_MAX_BYTES, rtb56Entry, rtb56Scans, rtb56SignedBy, rtb56Text } from '../yypost/rtb56.js';
import { fanzhirunStage, statusMap } from './status.js';

export const PROVIDER = 'Fanzhirun International';
export const CARRIER = 'fanzhirun';
export const FANZHIRUN_MAX_BYTES = RTB56_MAX_BYTES;
// No Fanzhirun International number shape is known, so any waybill-like number is asked: letters and digits, with a digit.
const NUMBER = /^(?=[A-Z]*\d)[A-Z0-9]{6,40}$/;
const ONWARD = /^[A-Z0-9]{6,40}$/;
// The forwarder's own scan at its warehouse abroad, which its tracker writes on China's clock: a provider relays the
// same scan at the UTC digits eight hours before, and on the warehouse's clock it would come after it was relayed.
const WAREHOUSE_SCAN = /^shipment arrived at facility$/i;
const CHINA_ZONE = 'Asia/Shanghai';
// A hub GOFO names by its code ("BWI.H", at Baltimore's airport), which no town names: a parcel leaving Texas for it was
// dated on Texas's clock, an hour after GOFO's own copy of the scan.
const GOFO_HUB = /^[A-Z]{3}\.H$/;

/** A number Fanzhirun International's lookup can be asked for, without spaces or hyphens. */
export function normalizeFanzhirunNumber(raw: string): string {
  const number = typeof raw === 'string' && raw.length <= 64 ? normalizeTrackingNumber(raw) : '';
  if (!NUMBER.test(number)) throw new InvalidInputError(PROVIDER, 'Fanzhirun International numbers are six to forty letters and digits');
  return number;
}

/**
 * The reply of Fanzhirun International's `Service.ashx` lookup on the rtb56 platform: an entry per number, with
 * the scans newest first. Only the entry whose `server_hawbcode` is the whole number asked is read;
 * the merchant's reference and the proof of delivery never are. The found layout is the platform's, every scan but the
 * forwarder's own at its warehouse abroad (`WAREHOUSE_SCAN`) keeps its wall clock whatever offset it states, and
 * `channel_hawbcode` is read as the delivering network's number without naming the network. A scan at a hub GOFO names
 * by its code is on the clock GOFO gives that hub.
 */
export function parseFanzhirun(payload: unknown, raw: string, readAt = Date.now()): CarrierResult {
  const number = normalizeFanzhirunNumber(raw);
  const { item, rows } = rtb56Entry(payload, number, PROVIDER);
  const events = rtb56Scans(rows, PROVIDER, fanzhirunStage, { offsets: false, zone: { name: CHINA_ZONE, readAt,
    dates: (row) => WAREHOUSE_SCAN.test(rtb56Text(row, 'track_description_en', PROVIDER) || rtb56Text(row, 'track_description', PROVIDER)) } });
  const latest = events[0]!;
  const staged = leadingScan(events, statusMap);
  const stage = staged?.stage as Stage | undefined;
  const country = countryCode(rtb56Text(item, 'destination_country', PROVIDER, 8));
  const onward = normalizeTrackingNumber(rtb56Text(item, 'channel_hawbcode', PROVIDER, 64));
  return dateWallClocks({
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
  }, ({ location = '', description = '' }) => {
    const zone = GOFO_HUB.test(location) ? gofoScanZone(location, description) : null;
    return zone ? { zone, basis: 'place' } : null;
  });
}
