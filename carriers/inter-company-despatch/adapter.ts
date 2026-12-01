import { courierNavigatorAdapter } from '../ubx-uk/courier-navigator.js';
import { INTER_COMPANY_DESPATCH } from './parser.js';

export const adapter = courierNavigatorAdapter(INTER_COMPANY_DESPATCH);
