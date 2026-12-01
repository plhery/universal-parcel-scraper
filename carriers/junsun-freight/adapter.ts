import type { AdapterFactory } from '../../core/adapter/index.js';
import { ollogisticAdapter, ollogisticPlainTenant } from '../kuqi/ollogistic.js';

/** Junsun Freight's ollogistic tenant, read as the platform's reply; no wording of its own has been seen. */
export const TENANT = ollogisticPlainTenant('junsun-freight', 'Junsun Freight', '802592.ollogistic.com', 4118);

export const adapter: AdapterFactory = ollogisticAdapter(TENANT);
