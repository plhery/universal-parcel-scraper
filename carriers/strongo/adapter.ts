import { courierManagerAdapter, type CourierManagerTenant } from '../24curier/couriermanager.js';

/** Strongo by KLG's account on the CourierManager platform, `appcont` 3070, whose tracker is titled `Strongo by KLG`. */
export const TENANT: CourierManagerTenant = { carrier: 'strongo', provider: 'Strongo by KLG', page: 'https://app.couriermanager.eu/cscourier/Main', appcont: '3070' };

export const adapter = courierManagerAdapter(TENANT);
