import { courierManagerAdapter, type CourierManagerTenant } from '../24curier/couriermanager.js';

/**
 * Eco Courier's account on the CourierManager platform, `appcont` 1372, which its site's tracking form posts to. Its page
 * keeps the platform's title and shows the courier's logo.
 */
export const TENANT: CourierManagerTenant = {
  carrier: 'eco-courier', provider: 'Eco Courier', page: 'https://app.couriermanager.eu/cscourier/Main', appcont: '1372', platformTitle: true,
};

export const adapter = courierManagerAdapter(TENANT);
