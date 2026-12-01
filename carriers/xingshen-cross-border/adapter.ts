import type { AdapterFactory } from '../../core/adapter/index.js';
import { ollogisticAdapter, ollogisticPlainTenant } from '../kuqi/ollogistic.js';

/** Xingshen Cross-border Logistics's ollogistic tenant, read as the platform's reply; no wording of its own has been seen. */
export const TENANT = ollogisticPlainTenant('xingshen-cross-border', 'Xingshen Cross-border Logistics', 'xskjwl.ollogistic.com', 622);

export const adapter: AdapterFactory = ollogisticAdapter(TENANT);
