import { courierManagerAdapter, type CourierManagerTenant } from '../24curier/couriermanager.js';

/** JH Courier's account on the CourierManager platform, `appcont` 1560, whose tracker is titled `JHC Info`. */
export const TENANT: CourierManagerTenant = { carrier: 'jh-courier', provider: 'JH Courier', page: 'https://app.couriermanager.eu/cscourier/Main', appcont: '1560' };

export const adapter = courierManagerAdapter(TENANT);
