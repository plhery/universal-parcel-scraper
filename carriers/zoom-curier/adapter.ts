import { courierManagerAdapter, type CourierManagerTenant } from '../24curier/couriermanager.js';

/** Zoom Curier's account on the CourierManager platform, `appcont` 3891, whose tracker is titled `ZOOM CURIER`. */
export const TENANT: CourierManagerTenant = { carrier: 'zoom-curier', provider: 'Zoom Curier', page: 'https://app.couriermanager.eu/cscourier/Main', appcont: '3891' };

export const adapter = courierManagerAdapter(TENANT);
