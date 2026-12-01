import { courierNavigatorAdapter } from '../ubx-uk/courier-navigator.js';
import { RAPID_DESPATCH } from './parser.js';

export const adapter = courierNavigatorAdapter(RAPID_DESPATCH);
