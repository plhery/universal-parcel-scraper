import type { AdapterFactory } from '../../core/adapter/index.js';
import { t6Adapter, t6PlainTenant } from '../eudore/t6.js';

/** Huaguo Cross-Border Logistics's T6 tenant, read as the platform's reply; no wording of its own has been seen. */
export const TENANT = t6PlainTenant('huaguo-cross-border', 'Huaguo Cross-Border Logistics', 'https://hghy.t6soft.com');

export const adapter: AdapterFactory = t6Adapter(TENANT);
