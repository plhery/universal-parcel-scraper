import type { AdapterFactory } from '../../core/adapter/index.js';
import { ollogisticAdapter, ollogisticPlainTenant } from '../kuqi/ollogistic.js';

/** Jinxinda International's ollogistic tenant, read as the platform's reply; no wording of its own has been seen. */
export const TENANT = ollogisticPlainTenant('jinxinda-international', 'Jinxinda International', 'szjxd.ollogistic.com', 3161);

export const adapter: AdapterFactory = ollogisticAdapter(TENANT);
