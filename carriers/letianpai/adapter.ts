import type { AdapterFactory } from '../../core/adapter/index.js';
import { ollogisticAdapter, ollogisticPlainTenant } from '../kuqi/ollogistic.js';

/** Letianpai International Freight's ollogistic tenant, read as the platform's reply; no wording of its own has been seen. */
export const TENANT = ollogisticPlainTenant('letianpai', 'Letianpai International Freight', 'ltpgj.ollogistic.com', 69);

export const adapter: AdapterFactory = ollogisticAdapter(TENANT);
