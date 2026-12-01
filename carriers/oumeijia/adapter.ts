import type { AdapterFactory } from '../../core/adapter/index.js';
import { ollogisticAdapter, ollogisticPlainTenant } from '../kuqi/ollogistic.js';

/** Oumeijia Supply Chain's ollogistic tenant, read as the platform's reply; no wording of its own has been seen. */
export const TENANT = ollogisticPlainTenant('oumeijia', 'Oumeijia Supply Chain', 'fdgj56.ollogistic.com', 828);

export const adapter: AdapterFactory = ollogisticAdapter(TENANT);
