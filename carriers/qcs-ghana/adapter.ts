import { courierManagerAdapter, type CourierManagerTenant } from '../24curier/couriermanager.js';

/** QCS Ghana's account on the CourierManager platform, `appcont` 5267, whose tracker is titled `QCS`. */
export const TENANT: CourierManagerTenant = { carrier: 'qcs-ghana', provider: 'QCS Ghana', page: 'https://app.couriermanager.eu/cscourier/Main', appcont: '5267' };

export const adapter = courierManagerAdapter(TENANT);
