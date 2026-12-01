import { courierNavigatorAdapter } from '../ubx-uk/courier-navigator.js';
import { NATIONWIDE_COURIER_SERVICE } from './parser.js';

export const adapter = courierNavigatorAdapter(NATIONWIDE_COURIER_SERVICE);
