import { courierNavigatorAdapter } from '../ubx-uk/courier-navigator.js';
import { DESPATCH_POINT } from './parser.js';

export const adapter = courierNavigatorAdapter(DESPATCH_POINT);
