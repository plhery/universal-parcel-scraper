import type { AdapterFactory } from '../../core/adapter/index.js';
import { ollogisticAdapter, ollogisticPlainTenant } from '../kuqi/ollogistic.js';

/** Xizhiwang International Freight's ollogistic tenant, read as the platform's reply; no wording of its own has been seen. */
export const TENANT = ollogisticPlainTenant('xizhiwang', 'Xizhiwang International Freight', 'xzw.ollogistic.com', 717);

export const adapter: AdapterFactory = ollogisticAdapter(TENANT);
