import type { AdapterFactory } from '../../core/adapter/index.js';
import { ollogisticAdapter, ollogisticPlainTenant } from '../kuqi/ollogistic.js';

/** Guangzhou Jinhai International Freight's ollogistic tenant, read as the platform's reply; no wording of its own has been seen. */
export const TENANT = ollogisticPlainTenant('jinhai-freight', 'Guangzhou Jinhai International Freight', 'jhex100.ollogistic.com', 791);

export const adapter: AdapterFactory = ollogisticAdapter(TENANT);
