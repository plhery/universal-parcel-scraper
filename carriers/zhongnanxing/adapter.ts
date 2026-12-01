import type { AdapterFactory } from '../../core/adapter/index.js';
import { ollogisticAdapter, ollogisticPlainTenant } from '../kuqi/ollogistic.js';

/** Zhongnanxing's ollogistic tenant, read as the platform's reply; no wording of its own has been seen. */
export const TENANT = ollogisticPlainTenant('zhongnanxing', 'Zhongnanxing', 'znx56.ollogistic.com', 801);

export const adapter: AdapterFactory = ollogisticAdapter(TENANT);
