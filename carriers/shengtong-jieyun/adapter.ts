import type { AdapterFactory } from '../../core/adapter/index.js';
import { ollogisticAdapter, ollogisticPlainTenant } from '../kuqi/ollogistic.js';

/** Shengtong Jieyun International Freight's ollogistic tenant, read as the platform's reply; no wording of its own has been seen. */
export const TENANT = ollogisticPlainTenant('shengtong-jieyun', 'Shengtong Jieyun International Freight', 'stjy56.ollogistic.com', 999);

export const adapter: AdapterFactory = ollogisticAdapter(TENANT);
