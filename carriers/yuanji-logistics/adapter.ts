import type { AdapterFactory } from '../../core/adapter/index.js';
import { ollogisticAdapter, ollogisticPlainTenant } from '../kuqi/ollogistic.js';

/** Yuanji Logistics's ollogistic tenant, read as the platform's reply; no wording of its own has been seen. */
export const TENANT = ollogisticPlainTenant('yuanji-logistics', 'Yuanji Logistics', 'yuanji56.ollogistic.com', 334);

export const adapter: AdapterFactory = ollogisticAdapter(TENANT);
