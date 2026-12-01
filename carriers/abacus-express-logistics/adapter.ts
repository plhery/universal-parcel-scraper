import { courierNavigatorAdapter } from '../ubx-uk/courier-navigator.js';
import { ABACUS_EXPRESS_LOGISTICS } from './parser.js';

export const adapter = courierNavigatorAdapter(ABACUS_EXPRESS_LOGISTICS);
