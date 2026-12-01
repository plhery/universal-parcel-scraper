import type { AdapterFactory } from '../../core/adapter/index.js';
import { ollogisticAdapter, ollogisticPlainTenant } from '../kuqi/ollogistic.js';

/** Jiahe International Freight's ollogistic tenant, read as the platform's reply; no wording of its own has been seen. */
export const TENANT = ollogisticPlainTenant('jiahe-freight', 'Jiahe International Freight', 'jhgjsz.ollogistic.com', 46);

export const adapter: AdapterFactory = ollogisticAdapter(TENANT);
