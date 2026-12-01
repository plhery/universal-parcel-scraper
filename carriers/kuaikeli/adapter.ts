import type { AdapterFactory } from '../../core/adapter/index.js';
import { ollogisticAdapter, ollogisticPlainTenant } from '../kuqi/ollogistic.js';

/** Kuaikeli Supply Chain's ollogistic tenant, read as the platform's reply; no wording of its own has been seen. */
export const TENANT = ollogisticPlainTenant('kuaikeli', 'Kuaikeli Supply Chain', 'kkl56.ollogistic.com', 1201);

export const adapter: AdapterFactory = ollogisticAdapter(TENANT);
