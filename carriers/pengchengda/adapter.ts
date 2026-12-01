import type { AdapterFactory } from '../../core/adapter/index.js';
import { ollogisticAdapter, ollogisticPlainTenant } from '../kuqi/ollogistic.js';

/** Pengchengda Supply Chain's ollogistic tenant, read as the platform's reply; no wording of its own has been seen. */
export const TENANT = ollogisticPlainTenant('pengchengda', 'Pengchengda Supply Chain', 'pcdexp.ollogistic.com', 1703);

export const adapter: AdapterFactory = ollogisticAdapter(TENANT);
