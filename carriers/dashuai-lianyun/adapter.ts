import type { AdapterFactory } from '../../core/adapter/index.js';
import { ollogisticAdapter, ollogisticPlainTenant } from '../kuqi/ollogistic.js';

/** Dashuai Lianyun's ollogistic tenant, read as the platform's reply; no wording of its own has been seen. */
export const TENANT = ollogisticPlainTenant('dashuai-lianyun', 'Dashuai Lianyun', '605838.ollogistic.com', 4287);

export const adapter: AdapterFactory = ollogisticAdapter(TENANT);
