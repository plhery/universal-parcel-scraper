import type { AdapterFactory } from '../../core/adapter/index.js';
import { ollogisticAdapter, ollogisticPlainTenant } from '../kuqi/ollogistic.js';

/** Rongjiada International Logistics's ollogistic tenant, read as the platform's reply; no wording of its own has been seen. */
export const TENANT = ollogisticPlainTenant('rongjiada', 'Rongjiada International Logistics', 'rongjiada.ollogistic.com', 1220);

export const adapter: AdapterFactory = ollogisticAdapter(TENANT);
