import type { AdapterFactory } from '../../core/adapter/index.js';
import { statusMap, eudoreStage } from './status.js';
import { t6Adapter, type T6Tenant } from './t6.js';

/** Eudore's line, the `tbwl` tenant (腾博物流) of the T6 platform. */
export const EUDORE: T6Tenant = {
  carrier: 'eudore', provider: 'Eudore', origin: 'https://tbwl.t6soft.com', stage: eudoreStage, statusMap,
};

export const adapter: AdapterFactory = t6Adapter(EUDORE);
