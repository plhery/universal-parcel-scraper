import { courierNavigatorAdapter } from '../ubx-uk/courier-navigator.js';
import { SURESPEED_COURIERS } from './parser.js';

export const adapter = courierNavigatorAdapter(SURESPEED_COURIERS);
