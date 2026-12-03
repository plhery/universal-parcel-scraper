import type { CarrierResult } from '../../core/result/index.js';
import { normalizePostdhNumber, parsePostdh, POSTDH_MAX_BYTES, type PostdhTenant } from '../zsda56/postdh.js';
import { quanminJiyunStage, statusMap } from './status.js';

export const PROVIDER = 'Quanmin Jiyun';
export const CARRIER = 'quanmin-jiyun';
export const QUANMIN_JIYUN_MAX_BYTES = POSTDH_MAX_BYTES;

const QUANMIN_JIYUN: PostdhTenant = { provider: PROVIDER, stage: quanminJiyunStage, statusMap };

/** A parcel number on the firm's tracker, without spaces or hyphens. */
export function normalizeQuanminJiyunNumber(raw: string): string {
  return normalizePostdhNumber(PROVIDER, raw);
}

/** Quanmin Jiyun's history for one parcel, newest first, on China's clock. */
export function parseQuanminJiyun(body: string, raw: string, readAt = Date.now()): CarrierResult {
  return parsePostdh(QUANMIN_JIYUN, body, normalizeQuanminJiyunNumber(raw), readAt);
}
