import type { CarrierResult } from '../../core/result/index.js';
import { normalizePostdhNumber, parsePostdh, POSTDH_MAX_BYTES, type PostdhTenant } from '../zsda56/postdh.js';
import { fengchiJiyunStage, statusMap } from './status.js';

export const PROVIDER = 'Fengchi Consolidation';
export const CARRIER = 'fengchi-jiyun';
export const FENGCHI_JIYUN_MAX_BYTES = POSTDH_MAX_BYTES;

const FENGCHI_JIYUN: PostdhTenant = { provider: PROVIDER, stage: fengchiJiyunStage, statusMap };

/** A parcel number on the firm's tracker, without spaces or hyphens. */
export function normalizeFengchiJiyunNumber(raw: string): string {
  return normalizePostdhNumber(PROVIDER, raw);
}

/** Fengchi Consolidation's history for one parcel, newest first, on China's clock. */
export function parseFengchiJiyun(body: string, raw: string, readAt = Date.now()): CarrierResult {
  return parsePostdh(FENGCHI_JIYUN, body, normalizeFengchiJiyunNumber(raw), readAt);
}
