import { courierNavigatorAdapter } from '../ubx-uk/courier-navigator.js';
import { EXPRESSAIR } from './parser.js';

export const adapter = courierNavigatorAdapter(EXPRESSAIR);
