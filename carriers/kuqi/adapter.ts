import type { AdapterFactory } from '../../core/adapter/index.js';
import { ollogisticAdapter, ollogisticPlainTenant } from './ollogistic.js';

/** Kuqi Supply Chain's ollogistic tenant, read as the platform's reply; no wording of its own has been seen. */
export const TENANT = ollogisticPlainTenant('kuqi', 'Kuqi Supply Chain', '618881.ollogistic.com', 4211);

export const adapter: AdapterFactory = ollogisticAdapter(TENANT);
