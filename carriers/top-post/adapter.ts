import type { AdapterFactory } from '../../core/adapter/index.js';
import { ollogisticAdapter, ollogisticPlainTenant } from '../kuqi/ollogistic.js';

/** Top Post's ollogistic tenant, read as the platform's reply; no wording of its own has been seen. */
export const TENANT = ollogisticPlainTenant('top-post', 'Top Post', 'toppost.ollogistic.com', 869);

export const adapter: AdapterFactory = ollogisticAdapter(TENANT);
