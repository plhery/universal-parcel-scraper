import { courierNavigatorAdapter } from '../ubx-uk/courier-navigator.js';
import { CE_COURIERS } from './parser.js';

export const adapter = courierNavigatorAdapter(CE_COURIERS);
