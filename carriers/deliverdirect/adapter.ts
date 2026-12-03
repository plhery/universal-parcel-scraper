import { ecomTrackingAdapter } from './ecomtracking.js';
import { DELIVERDIRECT } from './parser.js';

export const adapter = ecomTrackingAdapter(DELIVERDIRECT);
