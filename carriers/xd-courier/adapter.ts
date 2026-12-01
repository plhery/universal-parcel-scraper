import { courierManagerAdapter, type CourierManagerTenant } from '../24curier/couriermanager.js';

/** XD Courier's account on the CourierManager platform, `appcont` 380, whose tracker is titled `XD Courier`. */
export const TENANT: CourierManagerTenant = { carrier: 'xd-courier', provider: 'XD Courier', page: 'https://app.couriermanager.eu/cscourier/Main', appcont: '380' };

export const adapter = courierManagerAdapter(TENANT);
