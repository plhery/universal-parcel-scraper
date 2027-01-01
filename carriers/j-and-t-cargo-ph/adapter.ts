import type { AdapterFactory } from '../../core/adapter/index.js';
import { jntCargoAdapter } from '../j-and-t-cargo/adapter.js';
import { JNT_CARGO_PH } from './parser.js';

export const adapter: AdapterFactory = jntCargoAdapter(JNT_CARGO_PH);
