import { courierNavigatorAdapter } from '../ubx-uk/courier-navigator.js';
import { TEAM_AIR_EXPRESS } from './parser.js';

export const adapter = courierNavigatorAdapter(TEAM_AIR_EXPRESS);
