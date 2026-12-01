import { MTE_XPRESS } from './parser.js';
import { shipLogicAdapter } from './shiplogic.js';

export const adapter = shipLogicAdapter(MTE_XPRESS);
