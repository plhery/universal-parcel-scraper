import { courierNavigatorAdapter } from '../ubx-uk/courier-navigator.js';
import { PERFORM_WORLDWIDE } from './parser.js';

export const adapter = courierNavigatorAdapter(PERFORM_WORLDWIDE);
