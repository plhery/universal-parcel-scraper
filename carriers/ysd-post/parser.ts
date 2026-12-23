import type { CarrierResult } from '../../core/result/index.js';
import { parseHualeiPage, parseHualeiTrack, type HualeiOffsetClock, type HualeiRow, type HualeiTenant } from '../gzyl/hualei.js';
import { straightshipMappedStage } from '../straightship/status.js';
import { isYsdPostNotice, ysdPostStage, ysdPostWording } from './status.js';

export const PROVIDER = 'YSD Post';
export const YSD_POST_ORIGIN = 'http://106.55.233.167:8082';

// The line's own places in mainland China and at Hong Kong's airport, both on Beijing's clock.
const ORIGIN_PLACE = /^(?:CN|HKG?|SHENZHEN|HK international airport)$/i;
const CLOCK = /^(\d{4})-(\d{2})-(\d{2}) (\d{2}):(\d{2}):(\d{2})$/;
// A row the platform wrote as it happened, within this long after its clock, is on the platform's clock.
const LIVE_MS = 10 * 60_000;

const naive = (value: string | undefined): number | undefined => {
  const match = value ? CLOCK.exec(value.trim()) : null;
  return match ? Date.UTC(+match[1]!, +match[2]! - 1, +match[3]!, +match[4]!, +match[5]!, +match[6]!) : undefined;
};

// Canada Post's pickup, after the city the line writes before it ("Toronto,Shipment picked up by Canada Post"). Canada
// Post's own reply labels the pickup UTC, its other scans with their offsets, and the line copies the digits.
const CANADA_POST_PICKUP = /^(?:[^,]*,)?Shipment picked up by Canada Post$/;
// On the line to Canada through Straightship, the line copies Straightship's rows, a station row among them. Straightship's
// page says every clock is UTC, and the line copies the digits: on Ontario's clock the round's address problems would fall
// after midnight, and Straightship's record of the shipper's data would come eight hours before the line's pickup in China
// rather than seconds after it.
const STRAIGHTSHIP_STATION = /\bstraightship station\b/i;
// On the line to Germany through iMile, the line writes iMile's rows without a place, on Beijing's clock: on Germany's, each
// came seven hours after iMile's own scan. A row says so in iMile's words, its centre in 【】, or names
// iMile as the last mile.
const IMILE_ROW = /\byour order has arrived at ?【[^【】]+】|^imile\/ /i;

/**
 * A row's clock. The line's rows in China and at Hong Kong, and any row the platform wrote as it
 * happened (the customs rows without a place, for instance), are on Beijing's. The destination's
 * rows, which the platform imports hours or days later, keep their wall clocks: the airport's and
 * the delivery network's, USPS's in the United States. Canada Post's pickup keeps the UTC digits
 * Canada Post gives it, which on the city's clock would fall hours after Canada Post's instant,
 * and so do Straightship's rows on a record a Straightship station scanned. iMile's rows, which
 * have no place, are on Beijing's clock.
 */
export function ysdPostClock(row: HualeiRow, rows: readonly HualeiRow[] = []): 'platform' | 'wall' | HualeiOffsetClock {
  if (CANADA_POST_PICKUP.test(row.content.trim())) return { offset: '+00:00' };
  if (straightshipMappedStage(row.content) && rows.some((other) => STRAIGHTSHIP_STATION.test(other.content))) return { offset: '+00:00' };
  if (ORIGIN_PLACE.test(row.location.trim())) return 'platform';
  if (!row.location.trim() && rows.some((other) => IMILE_ROW.test(other.content.trim()))) return 'platform';
  const clock = naive(row.clock);
  const written = naive(row.written);
  return clock !== undefined && written !== undefined && written >= clock && written - clock <= LIVE_MS ? 'platform' : 'wall';
}

/**
 * YSD Post's own tenant of the Hualei platform. The tracker finds a record by YSD's own number, and
 * once the delivery network's number has taken the tracking number, a record can name YSD's number
 * nowhere: a lone record then answers it, and its tracking number is the delivery network's. On the
 * line to the United States that is a USPS or SpeedX number, which that carrier's own rule claims whole,
 * so the result names the carrier with it. On the line to Germany it is iMile's thirteen digits, a
 * layout other carriers share: a row in iMile's words names iMile.
 */
export const YSD_POST: HualeiTenant = {
  carrier: 'ysd-post', provider: PROVIDER, origin: YSD_POST_ORIGIN, stage: ysdPostStage, notice: isYsdPostNotice,
  split: (content, location) => ({ content: ysdPostWording(content), location }),
  ownNumber: /^YSD\d{9}YQ$/, unlabelledPartners: ['usps', 'speedx'],
  copiedPartner: { carrier: 'imile', copies: (row) => IMILE_ROW.test(row.content.trim()) }, clock: ysdPostClock,
};

/** The track interface's reply, or null when it holds no row for the number. */
export const parseYsdPostTrack = (payload: unknown, number: string, readAt?: number): CarrierResult | null =>
  parseHualeiTrack(payload, number, YSD_POST, readAt);
export const parseYsdPostPage = (html: string, number: string, readAt?: number): CarrierResult =>
  parseHualeiPage(html, number, YSD_POST, readAt);
