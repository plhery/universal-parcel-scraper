import { courierNavigatorAdapter } from '../ubx-uk/courier-navigator.js';
import { BNM_LOGISTICS } from './parser.js';

export const adapter = courierNavigatorAdapter(BNM_LOGISTICS);
