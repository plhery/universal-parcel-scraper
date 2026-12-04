import type { CarrierResult } from '../../core/result/index.js';
import { normalizePostdhNumber, parsePostdh, POSTDH_MAX_BYTES, type PostdhTenant } from '../zsda56/postdh.js';
import { mitonStage, statusMap } from './status.js';

export const PROVIDER = 'Miton';
export const CARRIER = 'miton';
export const MITON_MAX_BYTES = POSTDH_MAX_BYTES;

const MITON: PostdhTenant = { provider: PROVIDER, stage: mitonStage, statusMap };

/** A parcel number on the firm's tracker, without spaces or hyphens. */
export function normalizeMitonNumber(raw: string): string {
  return normalizePostdhNumber(PROVIDER, raw);
}

/** Miton's history for one parcel, newest first, on China's clock. */
export function parseMiton(body: string, raw: string, readAt = Date.now()): CarrierResult {
  return parsePostdh(MITON, body, normalizeMitonNumber(raw), readAt);
}
