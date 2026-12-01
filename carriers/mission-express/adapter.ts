import { courierNavigatorAdapter } from '../ubx-uk/courier-navigator.js';
import { MISSION_EXPRESS } from './parser.js';

export const adapter = courierNavigatorAdapter(MISSION_EXPRESS);
