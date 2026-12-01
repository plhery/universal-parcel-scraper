import type { AdapterFactory } from '../../core/adapter/index.js';
import { ollogisticAdapter, ollogisticPlainTenant } from '../kuqi/ollogistic.js';

/** Wodatong International Freight's ollogistic tenant, read as the platform's reply; no wording of its own has been seen. */
export const TENANT = ollogisticPlainTenant('wodatong', 'Wodatong International Freight', 'wdt.ollogistic.com', 1198);

export const adapter: AdapterFactory = ollogisticAdapter(TENANT);
