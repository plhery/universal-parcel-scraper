import type { CarrierResult } from '../../core/result/index.js';
import { normalizePostdhNumber, parsePostdh, POSTDH_MAX_BYTES, type PostdhTenant } from '../zsda56/postdh.js';
import { yifengJiyunStage, statusMap } from './status.js';

export const PROVIDER = 'Yifeng Jiyun';
export const CARRIER = 'yifeng-jiyun';
export const YIFENG_JIYUN_MAX_BYTES = POSTDH_MAX_BYTES;

const YIFENG_JIYUN: PostdhTenant = { provider: PROVIDER, stage: yifengJiyunStage, statusMap };

/** A parcel number on the firm's tracker, without spaces or hyphens. */
export function normalizeYifengJiyunNumber(raw: string): string {
  return normalizePostdhNumber(PROVIDER, raw);
}

/** Yifeng Jiyun's history for one parcel, newest first, on China's clock. */
export function parseYifengJiyun(body: string, raw: string, readAt = Date.now()): CarrierResult {
  return parsePostdh(YIFENG_JIYUN, body, normalizeYifengJiyunNumber(raw), readAt);
}
