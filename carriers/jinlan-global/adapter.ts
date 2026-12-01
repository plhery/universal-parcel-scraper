import type { AdapterFactory } from '../../core/adapter/index.js';
import { ollogisticAdapter, ollogisticPlainTenant } from '../kuqi/ollogistic.js';

/** Jinlan Global's ollogistic tenant, read as the platform's reply; no wording of its own has been seen. */
export const TENANT = ollogisticPlainTenant('jinlan-global', 'Jinlan Global', 'jlgj.ollogistic.com', 1014);

export const adapter: AdapterFactory = ollogisticAdapter(TENANT);
