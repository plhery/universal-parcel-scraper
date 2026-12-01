import type { CarrierResult } from '../../core/result/index.js';
import { normalizePostdhNumber, parsePostdh, POSTDH_MAX_BYTES, type PostdhTenant } from '../zsda56/postdh.js';
import { haixinExpressStage, statusMap } from './status.js';

export const PROVIDER = 'Haixin Express';
export const CARRIER = 'haixin-express';
export const HAIXIN_EXPRESS_MAX_BYTES = POSTDH_MAX_BYTES;

const HAIXIN_EXPRESS: PostdhTenant = { provider: PROVIDER, stage: haixinExpressStage, statusMap };

/** A parcel number on the firm's tracker, without spaces or hyphens. */
export function normalizeHaixinExpressNumber(raw: string): string {
  return normalizePostdhNumber(PROVIDER, raw);
}

/** Haixin Express's history for one parcel, newest first, on China's clock. */
export function parseHaixinExpress(body: string, raw: string, readAt = Date.now()): CarrierResult {
  return parsePostdh(HAIXIN_EXPRESS, body, normalizeHaixinExpressNumber(raw), readAt);
}
