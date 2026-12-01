import type { CarrierResult } from '../../core/result/index.js';
import { isPostdhChallenge, normalizePostdhNumber, parsePostdh, POSTDH_MAX_BYTES, type PostdhTenant } from './postdh.js';
import { statusMap, zsda56Stage } from './status.js';

export const PROVIDER = 'Zhuanshunda';
export const CARRIER = 'zsda56';
export const ZSDA56_MAX_BYTES = POSTDH_MAX_BYTES;

const ZSDA56: PostdhTenant = { provider: PROVIDER, stage: zsda56Stage, statusMap };

/** A parcel number on the firm's tracker, without spaces or hyphens: ZSD and six digits on the sample. */
export function normalizeZsda56Number(raw: string): string {
  return normalizePostdhNumber(PROVIDER, raw);
}

/** Whether a reply is a browser check a CDN or a cloud firewall put in place of the page. */
export const isChallenge = isPostdhChallenge;

/**
 * Zhuanshunda's history for one parcel, newest first: the page the site's form posts to, read by the reader shared
 * with the software's other sites. The firm works from Shenzhen, so every row is dated on China's clock.
 */
export function parseZsda56(body: string, raw: string, readAt = Date.now()): CarrierResult {
  return parsePostdh(ZSDA56, body, normalizeZsda56Number(raw), readAt);
}
