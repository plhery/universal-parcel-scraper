import type { AdapterFactory } from '../../core/adapter/index.js';
import { InvalidInputError } from '../../core/errors/index.js';
import { HualeiTracker } from '../gzyl/hualei.js';
import { PROVIDER, XINGHE_FREIGHT } from './parser.js';

export class XingheFreightTracker extends HualeiTracker {
  constructor(options: ConstructorParameters<typeof HualeiTracker>[1] = {}) { super(XINGHE_FREIGHT, options); }
}

/**
 * Readers type Xinghe's waybills without their last letter, or with another letter for it: GZXH, ten digits and Y,
 * alone or followed by a letter other than Q, asks with the Q in its place. Xinghe ends every waybill with YQ.
 * A waybill with a digit too few or too many is a typo the tracker never holds: it is refused before
 * asking, so the reader checks the number rather than waiting for scans that never come.
 */
export function xingheFreightNumber(raw: string): string {
  const number = raw.replace(/\s+/g, '').toUpperCase();
  if (/^GZXH\d{10}Y[A-PR-Z]?$/.test(number)) return `${number.slice(0, 15)}Q`;
  if (/^GZXH\d+YQ?$/.test(number) && !/^GZXH\d{10}YQ$/.test(number)) {
    throw new InvalidInputError(PROVIDER, 'Xinghe Freight waybills have GZXH, ten digits and YQ');
  }
  return raw;
}

export const adapter: AdapterFactory = (environment) => {
  const tracker = new XingheFreightTracker({ fetcher: environment.fetcher, recorder: environment.recorder, userAgent: environment.userAgent });
  return { id: 'xinghe-freight', recordsSteps: true, steps: ['direct', 'retry'], track: async (input, context) => tracker.fetch(xingheFreightNumber(input.number), context) };
};
