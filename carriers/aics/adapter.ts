import type { AdapterFactory } from '../../core/adapter/index.js';
import { xpresionAdapter } from '../airwings-india/xpresion.js';
import { AICS_FRANCHISE, AICS_SHIP, aicsService } from './parser.js';

// One lookup, on the service the tracking page picks for the number.
export const adapter: AdapterFactory = (environment) => {
  const franchise = xpresionAdapter(AICS_FRANCHISE)(environment);
  const ship = xpresionAdapter(AICS_SHIP)(environment);
  return { ...ship, track: (input, context) => (aicsService(input.number) === AICS_FRANCHISE ? franchise : ship).track(input, context) };
};
