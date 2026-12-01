import type { AdapterFactory } from '../../core/adapter/index.js';
import { ollogisticAdapter, ollogisticPlainTenant } from '../kuqi/ollogistic.js';

/** Jintaida Group's ollogistic tenant, read as the platform's reply; no wording of its own has been seen. */
export const TENANT = ollogisticPlainTenant('jintaida-group', 'Jintaida Group', '586001.ollogistic.com', 511);

export const adapter: AdapterFactory = ollogisticAdapter(TENANT);
