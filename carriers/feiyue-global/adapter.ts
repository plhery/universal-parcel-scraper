import type { AdapterFactory } from '../../core/adapter/index.js';
import { ollogisticAdapter, ollogisticPlainTenant } from '../kuqi/ollogistic.js';

/** Feiyue Global International Logistics's ollogistic tenant, read as the platform's reply; no wording of its own has been seen. */
export const TENANT = ollogisticPlainTenant('feiyue-global', 'Feiyue Global International Logistics', 'fly56.ollogistic.com', 604);

export const adapter: AdapterFactory = ollogisticAdapter(TENANT);
