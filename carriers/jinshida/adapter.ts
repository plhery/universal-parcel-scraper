import type { AdapterFactory } from '../../core/adapter/index.js';
import { ollogisticAdapter, ollogisticPlainTenant } from '../kuqi/ollogistic.js';

/** Jinshida's ollogistic tenant, read as the platform's reply; no wording of its own has been seen. */
export const TENANT = ollogisticPlainTenant('jinshida', 'Jinshida', 'jsdgj.ollogistic.com', 1072);

export const adapter: AdapterFactory = ollogisticAdapter(TENANT);
