import { courierNavigatorAdapter } from '../ubx-uk/courier-navigator.js';
import { ZEDCARZ } from './parser.js';

export const adapter = courierNavigatorAdapter(ZEDCARZ);
