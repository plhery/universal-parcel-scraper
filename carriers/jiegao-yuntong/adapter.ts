import type { AdapterFactory } from '../../core/adapter/index.js';
import { ollogisticAdapter, ollogisticPlainTenant } from '../kuqi/ollogistic.js';

/** Jiegao Yuntong's ollogistic tenant, read as the platform's reply; no wording of its own has been seen. */
export const TENANT = ollogisticPlainTenant('jiegao-yuntong', 'Jiegao Yuntong', 'jgyt.ollogistic.com', 1361);

export const adapter: AdapterFactory = ollogisticAdapter(TENANT);
