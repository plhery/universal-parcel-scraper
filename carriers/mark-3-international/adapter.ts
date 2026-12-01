import { courierNavigatorAdapter } from '../ubx-uk/courier-navigator.js';
import { MARK_3_INTERNATIONAL } from './parser.js';

export const adapter = courierNavigatorAdapter(MARK_3_INTERNATIONAL);
