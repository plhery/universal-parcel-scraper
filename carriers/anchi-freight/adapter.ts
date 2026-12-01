import type { AdapterFactory } from '../../core/adapter/index.js';
import { ollogisticAdapter, ollogisticPlainTenant } from '../kuqi/ollogistic.js';

/** Anchi International Freight's ollogistic tenant, read as the platform's reply; no wording of its own has been seen. */
export const TENANT = ollogisticPlainTenant('anchi-freight', 'Anchi International Freight', 'acgj.ollogistic.com', 541);

export const adapter: AdapterFactory = ollogisticAdapter(TENANT);
