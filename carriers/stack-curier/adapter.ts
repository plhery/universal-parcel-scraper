import { courierManagerAdapter, type CourierManagerTenant } from '../24curier/couriermanager.js';

/** Stack Curier's account on the CourierManager platform, `appcont` 310, whose tracker is titled `Stack Curier`. */
export const TENANT: CourierManagerTenant = { carrier: 'stack-curier', provider: 'Stack Curier', page: 'https://app.couriermanager.eu/cscourier/Main', appcont: '310' };

export const adapter = courierManagerAdapter(TENANT);
