import { ecomTrackingAdapter } from '../deliverdirect/ecomtracking.js';
import { DELIVER_E } from './parser.js';

export const adapter = ecomTrackingAdapter(DELIVER_E);
