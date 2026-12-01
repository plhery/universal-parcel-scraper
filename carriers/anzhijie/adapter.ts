import type { AdapterFactory } from '../../core/adapter/index.js';
import { ollogisticAdapter, ollogisticPlainTenant } from '../kuqi/ollogistic.js';

/** Anzhijie Supply Chain's ollogistic tenant, read as the platform's reply; no wording of its own has been seen. */
export const TENANT = ollogisticPlainTenant('anzhijie', 'Anzhijie Supply Chain', 'azj.ollogistic.com', 1730);

export const adapter: AdapterFactory = ollogisticAdapter(TENANT);
