import { ecomTrackingAdapter } from '../deliverdirect/ecomtracking.js';
import { KART2DOOR } from './parser.js';

export const adapter = ecomTrackingAdapter(KART2DOOR);
