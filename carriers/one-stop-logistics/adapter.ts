import { courierNavigatorAdapter } from '../ubx-uk/courier-navigator.js';
import { ONE_STOP_LOGISTICS } from './parser.js';

export const adapter = courierNavigatorAdapter(ONE_STOP_LOGISTICS);
