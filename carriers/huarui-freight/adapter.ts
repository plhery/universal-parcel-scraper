import type { AdapterFactory } from '../../core/adapter/index.js';
import { ollogisticAdapter, ollogisticPlainTenant } from '../kuqi/ollogistic.js';

/** Huarui International Freight's ollogistic tenant, read as the platform's reply; no wording of its own has been seen. */
export const TENANT = ollogisticPlainTenant('huarui-freight', 'Huarui International Freight', 'zjhrgj.ollogistic.com', 3123);

export const adapter: AdapterFactory = ollogisticAdapter(TENANT);
