import { courierNavigatorAdapter } from '../ubx-uk/courier-navigator.js';
import { IMPACT_EXPRESS_UK } from './parser.js';

export const adapter = courierNavigatorAdapter(IMPACT_EXPRESS_UK);
