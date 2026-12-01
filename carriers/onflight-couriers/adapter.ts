import { courierNavigatorAdapter } from '../ubx-uk/courier-navigator.js';
import { ONFLIGHT_COURIERS } from './parser.js';

export const adapter = courierNavigatorAdapter(ONFLIGHT_COURIERS);
