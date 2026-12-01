import type { AdapterFactory } from '../../core/adapter/index.js';
import { ollogisticAdapter, ollogisticPlainTenant } from '../kuqi/ollogistic.js';

/** Ruisheng International E-commerce Logistics's ollogistic tenant, read as the platform's reply; no wording of its own has been seen. */
export const TENANT = ollogisticPlainTenant('ruisheng-express', 'Ruisheng International E-commerce Logistics', 'rs-express.ollogistic.com', 349);

export const adapter: AdapterFactory = ollogisticAdapter(TENANT);
