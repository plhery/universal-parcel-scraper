import type { CarrierResult } from '../../core/result/index.js';
import { normalizePostdhNumber, parsePostdh, POSTDH_MAX_BYTES, type PostdhTenant } from '../zsda56/postdh.js';
import { skyjetLogisticsStage, statusMap } from './status.js';

export const PROVIDER = 'SkyJet Logistics';
export const CARRIER = 'skyjet-logistics';
export const SKYJET_LOGISTICS_MAX_BYTES = POSTDH_MAX_BYTES;

const SKYJET_LOGISTICS: PostdhTenant = { provider: PROVIDER, stage: skyjetLogisticsStage, statusMap };

/** A parcel number on the firm's tracker, without spaces or hyphens. */
export function normalizeSkyjetLogisticsNumber(raw: string): string {
  return normalizePostdhNumber(PROVIDER, raw);
}

/** SkyJet Logistics's history for one parcel, newest first, on China's clock. */
export function parseSkyjetLogistics(body: string, raw: string, readAt = Date.now()): CarrierResult {
  return parsePostdh(SKYJET_LOGISTICS, body, normalizeSkyjetLogisticsNumber(raw), readAt);
}
