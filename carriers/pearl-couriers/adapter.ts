import { courierNavigatorAdapter } from '../ubx-uk/courier-navigator.js';
import { PEARL_COURIERS } from './parser.js';

export const adapter = courierNavigatorAdapter(PEARL_COURIERS);
