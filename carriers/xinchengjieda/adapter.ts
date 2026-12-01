import type { AdapterFactory } from '../../core/adapter/index.js';
import { ollogisticAdapter, ollogisticPlainTenant } from '../kuqi/ollogistic.js';

/** Xinchengjieda International Logistics's ollogistic tenant, read as the platform's reply; no wording of its own has been seen. */
export const TENANT = ollogisticPlainTenant('xinchengjieda', 'Xinchengjieda International Logistics', 'cnxcjd.ollogistic.com', 352);

export const adapter: AdapterFactory = ollogisticAdapter(TENANT);
