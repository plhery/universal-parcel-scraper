import type { AdapterFactory } from '../../core/adapter/index.js';
import { t6Adapter, t6PlainTenant } from '../eudore/t6.js';

/** Yueyang International Supply Chain's T6 tenant, read as the platform's reply; no wording of its own has been seen. */
export const TENANT = t6PlainTenant('yueyang-supply-chain', 'Yueyang International Supply Chain', 'https://sxyy.t6soft.com');

export const adapter: AdapterFactory = t6Adapter(TENANT);
