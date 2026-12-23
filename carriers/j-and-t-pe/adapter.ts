import type { AdapterFactory } from '../../core/adapter/index.js';
import { jAndTPhoneAdapter } from '../j-and-t-co/official.js';
import { J_AND_T_PE } from './parser.js';

export const adapter: AdapterFactory = jAndTPhoneAdapter(J_AND_T_PE);
