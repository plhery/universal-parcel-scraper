import type { AdapterFactory } from '../../core/adapter/index.js';
import { ollogisticAdapter, ollogisticPlainTenant } from '../kuqi/ollogistic.js';

/** Longyun Sutong International Freight's ollogistic tenant, read as the platform's reply; no wording of its own has been seen. */
export const TENANT = ollogisticPlainTenant('longyun-sutong', 'Longyun Sutong International Freight', 'szlyst56.ollogistic.com', 898);

export const adapter: AdapterFactory = ollogisticAdapter(TENANT);
