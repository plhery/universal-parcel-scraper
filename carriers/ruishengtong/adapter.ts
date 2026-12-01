import type { AdapterFactory } from '../../core/adapter/index.js';
import { ollogisticAdapter, ollogisticPlainTenant } from '../kuqi/ollogistic.js';

/** Ruishengtong Supply Chain's ollogistic tenant, read as the platform's reply; no wording of its own has been seen. */
export const TENANT = ollogisticPlainTenant('ruishengtong', 'Ruishengtong Supply Chain', 'rstgyl.ollogistic.com', 1030);

export const adapter: AdapterFactory = ollogisticAdapter(TENANT);
