import { courierNavigatorAdapter } from '../ubx-uk/courier-navigator.js';
import { AXIS_GLOBAL_FREIGHT } from './parser.js';

export const adapter = courierNavigatorAdapter(AXIS_GLOBAL_FREIGHT);
