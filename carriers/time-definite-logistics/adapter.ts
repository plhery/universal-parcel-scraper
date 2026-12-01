import { courierNavigatorAdapter } from '../ubx-uk/courier-navigator.js';
import { TIME_DEFINITE_LOGISTICS } from './parser.js';

export const adapter = courierNavigatorAdapter(TIME_DEFINITE_LOGISTICS);
