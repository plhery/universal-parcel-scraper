import { courierNavigatorAdapter } from '../ubx-uk/courier-navigator.js';
import { LOGIX_COURIERS } from './parser.js';

export const adapter = courierNavigatorAdapter(LOGIX_COURIERS);
