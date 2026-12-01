import { courierNavigatorAdapter } from '../ubx-uk/courier-navigator.js';
import { QUICKSHIFT_UK } from './parser.js';

export const adapter = courierNavigatorAdapter(QUICKSHIFT_UK);
