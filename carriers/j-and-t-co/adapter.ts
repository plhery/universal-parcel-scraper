import type { AdapterFactory } from '../../core/adapter/index.js';
import { jAndTPhoneAdapter } from './official.js';
import { J_AND_T_CO } from './parser.js';

export const adapter: AdapterFactory = jAndTPhoneAdapter(J_AND_T_CO);
