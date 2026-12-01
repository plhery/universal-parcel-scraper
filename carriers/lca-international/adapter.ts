import { courierNavigatorAdapter } from '../ubx-uk/courier-navigator.js';
import { LCA_INTERNATIONAL } from './parser.js';

export const adapter = courierNavigatorAdapter(LCA_INTERNATIONAL);
