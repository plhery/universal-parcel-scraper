import type { AdapterFactory } from '../../core/adapter/index.js';
import { ollogisticAdapter, ollogisticPlainTenant } from '../kuqi/ollogistic.js';

/** Fullshine Freight's ollogistic tenant, read as the platform's reply; no wording of its own has been seen. */
export const TENANT = ollogisticPlainTenant('fullshine-freight', 'Fullshine Freight', 'fullshine.ollogistic.com', 906);

export const adapter: AdapterFactory = ollogisticAdapter(TENANT);
