import { courierNavigatorAdapter } from '../ubx-uk/courier-navigator.js';
import { DX_PARTNERS } from './parser.js';

export const adapter = courierNavigatorAdapter(DX_PARTNERS);
