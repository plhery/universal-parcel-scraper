import { factsAdapter } from './facts.js';
import { site } from './parser.js';

export const adapter = factsAdapter(site);
