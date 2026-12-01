import type { AdapterFactory } from '../../core/adapter/index.js';
import { ollogisticAdapter, ollogisticPlainTenant } from '../kuqi/ollogistic.js';

/** Duxiu Kaixin's ollogistic tenant, read as the platform's reply; no wording of its own has been seen. */
export const TENANT = ollogisticPlainTenant('duxiu-kaixin', 'Duxiu Kaixin', 'dxkx.ollogistic.com', 1999);

export const adapter: AdapterFactory = ollogisticAdapter(TENANT);
