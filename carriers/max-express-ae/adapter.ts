import type { AdapterFactory } from '../../core/adapter/index.js';
import { TssSmartTracker } from '../fynex/tssSmart.js';
import { maxExpress } from './parser.js';

export { maxExpress, normalizeMaxExpressNumber, parseMaxExpress } from './parser.js';

// No recognition: no public page shows a MAX Express number, so no detection rule offers it and
// preflight never asks it.
export const adapter: AdapterFactory = (environment) => {
  const tracker = new TssSmartTracker(maxExpress, environment);
  return {
    id: maxExpress.carrier, recordsSteps: true, steps: ['direct', 'retry'],
    track: (input, context) => tracker.fetch(input.number, context),
  };
};
