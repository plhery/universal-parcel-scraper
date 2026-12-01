import type { AdapterFactory } from '../../core/adapter/index.js';
import { ollogisticAdapter, ollogisticPlainTenant } from '../kuqi/ollogistic.js';

/** Bojue Cargo Freight's ollogistic tenant, read as the platform's reply; no wording of its own has been seen. */
export const TENANT = ollogisticPlainTenant('bojue-cargo', 'Bojue Cargo Freight', 'bojue.ollogistic.com', 2133);

export const adapter: AdapterFactory = ollogisticAdapter(TENANT);
