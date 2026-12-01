import type { StepRecorder } from '../../core/telemetry/index.js';
import { BOE_TENANT } from './parser.js';
import { TrackingprodTracker, trackingprodAdapter } from './trackingprod.js';

export { BOE_API } from './parser.js';

/** Best Overnite's lookup on its tracking service. */
export class BestOverniteTracker extends TrackingprodTracker {
  constructor(options: { fetcher?: typeof fetch; recorder?: StepRecorder; userAgent?: string } = {}) {
    super(BOE_TENANT, options);
  }
}

export const adapter = trackingprodAdapter(BOE_TENANT);
