import { hyperionAdapter, type HyperionTenant } from './hyperion.js';

export const MOUNTAIN_MOVERS: HyperionTenant = {
  id: 'mountain-movers', provider: 'mountain-movers', name: 'Mountain Movers', origin: 'https://mountainmovers.hyperiontms.com',
};

export const adapter = hyperionAdapter(MOUNTAIN_MOVERS);
