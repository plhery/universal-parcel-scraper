import type { AdapterFactory } from '../../core/adapter/index.js';
import { t6Adapter, t6PlainTenant } from '../eudore/t6.js';

/** Luchengjunda Logistics Supply Chain's T6 tenant, read as the platform's reply; no wording of its own has been seen. */
export const TENANT = t6PlainTenant('luchengjunda', 'Luchengjunda Logistics Supply Chain', 'https://lcgyl.t6soft.com');

export const adapter: AdapterFactory = t6Adapter(TENANT);
