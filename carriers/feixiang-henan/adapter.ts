import type { AdapterFactory } from '../../core/adapter/index.js';
import { ollogisticAdapter, ollogisticPlainTenant } from '../kuqi/ollogistic.js';

/** Henan Feixiang International Freight's ollogistic tenant, read as the platform's reply; no wording of its own has been seen. */
export const TENANT = ollogisticPlainTenant('feixiang-henan', 'Henan Feixiang International Freight', 'fly.ollogistic.com', 496);

export const adapter: AdapterFactory = ollogisticAdapter(TENANT);
