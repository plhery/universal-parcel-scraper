import type { AdapterFactory } from '../../core/adapter/index.js';
import { normalizeTrackingNumber } from '../../core/detection/index.js';
import { InvalidInputError } from '../../core/errors/index.js';
import { HualeiTracker } from '../gzyl/hualei.js';
import { PROVIDER, XINGHE_FREIGHT } from './parser.js';

export class XingheFreightTracker extends HualeiTracker {
  constructor(options: ConstructorParameters<typeof HualeiTracker>[1] = {}) { super(XINGHE_FREIGHT, options); }
}

/**
 * A slip in the letters of a waybill is put right by `normalizeTrackingNumber`. A waybill with
 * a digit too few or too many is a typo the tracker never holds: it is refused before asking, so the
 * reader checks the number rather than waiting for scans that never come.
 */
export function xingheFreightNumber(raw: string): string {
  const number = normalizeTrackingNumber(raw);
  if (!/^GZXH\d+YQ?$/.test(number)) return raw;
  if (!/^GZXH\d{10}YQ$/.test(number)) throw new InvalidInputError(PROVIDER, 'Xinghe Freight waybills have GZXH, ten digits and YQ');
  return number;
}

export const adapter: AdapterFactory = (environment) => {
  const tracker = new XingheFreightTracker({ fetcher: environment.fetcher, recorder: environment.recorder, userAgent: environment.userAgent });
  return { id: 'xinghe-freight', recordsSteps: true, steps: ['direct', 'retry'], track: async (input, context) => tracker.fetch(xingheFreightNumber(input.number), context) };
};
