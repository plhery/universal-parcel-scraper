import type { AdapterFactory } from '../../core/adapter/index.js';
import { ollogisticAdapter, ollogisticPlainTenant } from '../kuqi/ollogistic.js';

/** Shina International's ollogistic tenant, read as the platform's reply; no wording of its own has been seen. */
export const TENANT = ollogisticPlainTenant('shina-international', 'Shina International', 'shina.ollogistic.com', 803);

export const adapter: AdapterFactory = ollogisticAdapter(TENANT);
