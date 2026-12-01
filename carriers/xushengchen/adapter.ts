import type { AdapterFactory } from '../../core/adapter/index.js';
import { ollogisticAdapter, ollogisticPlainTenant } from '../kuqi/ollogistic.js';

/** Xushengchen Freight's ollogistic tenant, read as the platform's reply; no wording of its own has been seen. */
export const TENANT = ollogisticPlainTenant('xushengchen', 'Xushengchen Freight', 'xsc.ollogistic.com', 1874);

export const adapter: AdapterFactory = ollogisticAdapter(TENANT);
