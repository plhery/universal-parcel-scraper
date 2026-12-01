import type { AdapterFactory } from '../../core/adapter/index.js';
import { HualeiTracker } from '../gzyl/hualei.js';
import { YITAI_SUPPLY_CHAIN } from './parser.js';

export class YitaiSupplyChainTracker extends HualeiTracker {
  constructor(options: ConstructorParameters<typeof HualeiTracker>[1] = {}) { super(YITAI_SUPPLY_CHAIN, options); }
}

export const adapter: AdapterFactory = (environment) => {
  const tracker = new YitaiSupplyChainTracker({ fetcher: environment.fetcher, recorder: environment.recorder, userAgent: environment.userAgent });
  return {
    id: 'yitai-supply-chain', recordsSteps: true, steps: ['direct', 'retry'],
    track: (input, context) => tracker.fetch(input.number, context),
    recognize: (number, context) => tracker.recognize(number, context),
  };
};
