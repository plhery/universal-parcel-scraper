import type { AdapterFactory } from '../../core/adapter/index.js';
import { itdidaAdapter, ItdidaTracker, type ItdidaOptions } from '../whwdt/itdida.js';
import { HUALIHANG } from './parser.js';

export class HualihangTracker extends ItdidaTracker {
  constructor(options: ItdidaOptions = {}) {
    super(HUALIHANG, options);
  }
}

export const adapter: AdapterFactory = itdidaAdapter(HUALIHANG);
