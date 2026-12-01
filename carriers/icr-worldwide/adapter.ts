import { courierNavigatorAdapter } from '../ubx-uk/courier-navigator.js';
import { ICR_WORLDWIDE } from './parser.js';

export const adapter = courierNavigatorAdapter(ICR_WORLDWIDE);
