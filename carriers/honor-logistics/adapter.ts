import type { AdapterFactory } from '../../core/adapter/index.js';
import { ollogisticAdapter, ollogisticPlainTenant } from '../kuqi/ollogistic.js';

/** Honor Logistics's ollogistic tenant, read as the platform's reply; no wording of its own has been seen. */
export const TENANT = ollogisticPlainTenant('honor-logistics', 'Honor Logistics', 'honorlogistics.ollogistic.com', 707);

export const adapter: AdapterFactory = ollogisticAdapter(TENANT);
