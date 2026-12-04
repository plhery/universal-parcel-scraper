import type { AdapterFactory } from '../../core/adapter/index.js';
import { t6Adapter, type T6Tenant } from '../eudore/t6.js';
import { jingshengxinStage, statusMap } from './status.js';

/** Jingshengxin International Supply Chain's own T6 server. */
export const TENANT: T6Tenant = {
  carrier: 'jingshengxin', provider: 'Jingshengxin International Supply Chain', origin: 'http://120.76.43.89:8480',
  stage: jingshengxinStage, statusMap,
};

export const adapter: AdapterFactory = t6Adapter(TENANT);
