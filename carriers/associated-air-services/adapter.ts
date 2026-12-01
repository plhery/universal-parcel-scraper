import { courierNavigatorAdapter } from '../ubx-uk/courier-navigator.js';
import { ASSOCIATED_AIR_SERVICES } from './parser.js';

export const adapter = courierNavigatorAdapter(ASSOCIATED_AIR_SERVICES);
