import type { AdapterFactory } from '../../core/adapter/index.js';
import { ollogisticAdapter, ollogisticPlainTenant } from '../kuqi/ollogistic.js';

/** Jingzhou Huiyuan's ollogistic tenant, read as the platform's reply; no wording of its own has been seen. */
export const TENANT = ollogisticPlainTenant('jingzhou-huiyuan', 'Jingzhou Huiyuan', 'jzhy.ollogistic.com', 3424);

export const adapter: AdapterFactory = ollogisticAdapter(TENANT);
