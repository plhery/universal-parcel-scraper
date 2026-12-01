import type { AdapterFactory } from '../../core/adapter/index.js';
import { ollogisticAdapter, ollogisticPlainTenant } from '../kuqi/ollogistic.js';

/** 615 International Supply Chain's ollogistic tenant, read as the platform's reply; no wording of its own has been seen. */
export const TENANT = ollogisticPlainTenant('615-scm', '615 International Supply Chain', '615scm.ollogistic.com', 3401);

export const adapter: AdapterFactory = ollogisticAdapter(TENANT);
