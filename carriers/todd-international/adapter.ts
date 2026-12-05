import type { AdapterFactory } from '../../core/adapter/index.js';
import { t6Adapter, t6PlainTenant } from '../eudore/t6.js';

/** TODD International Express's T6 tenant, read as the platform's reply; no wording of its own has been seen. */
export const TENANT = t6PlainTenant('todd-international', 'TODD International Express', 'http://www.cntodd.top');

export const adapter: AdapterFactory = t6Adapter(TENANT);
