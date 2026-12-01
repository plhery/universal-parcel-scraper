import { courierNavigatorAdapter } from '../ubx-uk/courier-navigator.js';
import { EASTWEST_CARGO } from './parser.js';

export const adapter = courierNavigatorAdapter(EASTWEST_CARGO);
