import { courierNavigatorAdapter } from '../ubx-uk/courier-navigator.js';
import { RST_DIRECT } from './parser.js';

export const adapter = courierNavigatorAdapter(RST_DIRECT);
