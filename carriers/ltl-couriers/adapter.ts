import { xpresionAdapter } from '../airwings-india/xpresion.js';
import { LTL_COURIERS } from './parser.js';

export const adapter = xpresionAdapter(LTL_COURIERS);
