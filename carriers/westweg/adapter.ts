import type { AdapterFactory } from '../../core/adapter/index.js';
import { itdidaAdapter, ItdidaTracker, type ItdidaOptions } from '../whwdt/itdida.js';
import { WESTWEG } from './parser.js';

export class WestwegTracker extends ItdidaTracker {
  constructor(options: ItdidaOptions = {}) {
    super(WESTWEG, options);
  }
}

export const adapter: AdapterFactory = itdidaAdapter(WESTWEG);
