import type { AdapterFactory } from '../../core/adapter/index.js';
import { itdidaAdapter, ItdidaTracker, type ItdidaOptions } from '../whwdt/itdida.js';
import { UVAN } from './parser.js';

export class UvanTracker extends ItdidaTracker {
  constructor(options: ItdidaOptions = {}) {
    super(UVAN, options);
  }
}

export const adapter: AdapterFactory = itdidaAdapter(UVAN);
