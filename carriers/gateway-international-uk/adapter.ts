import { courierNavigatorAdapter } from '../ubx-uk/courier-navigator.js';
import { GATEWAY_INTERNATIONAL_UK } from './parser.js';

export const adapter = courierNavigatorAdapter(GATEWAY_INTERNATIONAL_UK);
