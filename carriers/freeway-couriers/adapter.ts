import { courierManagerAdapter, type CourierManagerTenant } from '../24curier/couriermanager.js';

/** Freeway Couriers's account on the CourierManager platform, `appcont` 3401, whose tracker is titled `Freeway Couriers`. */
export const TENANT: CourierManagerTenant = { carrier: 'freeway-couriers', provider: 'Freeway Couriers', page: 'https://app.couriermanager.eu/cscourier/Main', appcont: '3401' };

export const adapter = courierManagerAdapter(TENANT);
