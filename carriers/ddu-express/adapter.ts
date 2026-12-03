import type { AdapterFactory } from '../../core/adapter/index.js';
import { TssSmartTracker } from '../fynex/tssSmart.js';
import { dduExpress } from './parser.js';

export { dduExpress, normalizeDduExpressNumber, parseDduExpress } from './parser.js';

// No recognition: no public page shows a DDU Express number, so no detection rule offers it and
// preflight never asks it.
export const adapter: AdapterFactory = (environment) => {
  const tracker = new TssSmartTracker(dduExpress, environment);
  return {
    id: dduExpress.carrier, recordsSteps: true, steps: ['direct', 'retry'],
    track: (input, context) => tracker.fetch(input.number, context),
  };
};
