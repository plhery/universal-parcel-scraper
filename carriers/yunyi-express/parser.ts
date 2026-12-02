import type { CarrierResult } from '../../core/result/index.js';
import { normalizePostdhNumber, parsePostdh, POSTDH_MAX_BYTES, type PostdhTenant } from '../zsda56/postdh.js';
import { yunyiExpressStage, statusMap } from './status.js';

export const PROVIDER = 'Yunyi International Express';
export const CARRIER = 'yunyi-express';
export const YUNYI_EXPRESS_MAX_BYTES = POSTDH_MAX_BYTES;

const YUNYI_EXPRESS: PostdhTenant = { provider: PROVIDER, stage: yunyiExpressStage, statusMap };

/** A parcel number on the firm's tracker, without spaces or hyphens. */
export function normalizeYunyiExpressNumber(raw: string): string {
  return normalizePostdhNumber(PROVIDER, raw);
}

/** Yunyi International Express's history for one parcel, newest first, on China's clock. */
export function parseYunyiExpress(body: string, raw: string, readAt = Date.now()): CarrierResult {
  return parsePostdh(YUNYI_EXPRESS, body, normalizeYunyiExpressNumber(raw), readAt);
}
