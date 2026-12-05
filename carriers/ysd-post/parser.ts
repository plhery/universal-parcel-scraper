import type { CarrierResult } from '../../core/result/index.js';
import { parseHualeiPage, parseHualeiTrack, type HualeiRow, type HualeiTenant } from '../gzyl/hualei.js';
import { ysdPostStage } from './status.js';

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

/**
 * A row's clock. The line's rows in China and at Hong Kong, and any row the platform wrote as it
 * happened (the customs rows without a place, for instance), are on Beijing's. The destination's
 * rows, which the platform imports hours or days later, keep their wall clocks: the airport's and
 * the delivery network's, USPS's in the United States.
 */
export function ysdPostClock(row: HualeiRow): 'platform' | 'wall' {
  if (ORIGIN_PLACE.test(row.location.trim())) return 'platform';
  const clock = naive(row.clock);
  const written = naive(row.written);
  return clock !== undefined && written !== undefined && written >= clock && written - clock <= LIVE_MS ? 'platform' : 'wall';
}

/**
 * YSD Post's own tenant of the Hualei platform. The tracker finds a record by YSD's own number, and
 * once the delivery network's number has taken the tracking number, a record can name YSD's number
 * nowhere: a lone record then answers it, and its tracking number is the delivery network's. On the
 * line to the United States that is USPS's number, which USPS's own rule claims whole, so the result
 * names USPS with it.
 */
export const YSD_POST: HualeiTenant = {
  carrier: 'ysd-post', provider: PROVIDER, origin: YSD_POST_ORIGIN, stage: ysdPostStage,
  ownNumber: /^YSD\d{9}YQ$/, unlabelledPartners: ['usps'], clock: ysdPostClock,
};

/** The track interface's reply, or null when it holds no row for the number. */
export const parseYsdPostTrack = (payload: unknown, number: string, readAt?: number): CarrierResult | null =>
  parseHualeiTrack(payload, number, YSD_POST, readAt);
export const parseYsdPostPage = (html: string, number: string, readAt?: number): CarrierResult =>
  parseHualeiPage(html, number, YSD_POST, readAt);
