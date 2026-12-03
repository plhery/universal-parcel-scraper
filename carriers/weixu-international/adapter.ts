import type { AdapterFactory } from '../../core/adapter/index.js';
import { t6Adapter, t6PlainTenant, type T6Tenant } from '../eudore/t6.js';

/** Weixu's own T6 tracker, on a bare address over plain HTTP only, which its site's tracking page asks. */
export const WEIXU_ORIGIN = 'http://120.55.41.78:8180';

/** Weixu International Logistics (威旭国际物流), a tenant of the T6 platform; its rows take the shared wording rules. */
export const WEIXU: T6Tenant = t6PlainTenant('weixu-international', 'Weixu International Logistics', WEIXU_ORIGIN);

export const adapter: AdapterFactory = t6Adapter(WEIXU);
