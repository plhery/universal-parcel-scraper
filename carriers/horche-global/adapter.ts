import type { AdapterFactory } from '../../core/adapter/index.js';
import { siteAdapter } from '../jetspeed/adapter.js';
import { HORCHE_GLOBAL } from './parser.js';

export const adapter: AdapterFactory = siteAdapter(HORCHE_GLOBAL);
