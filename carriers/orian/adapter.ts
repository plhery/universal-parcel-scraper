import type { AdapterFactory } from '../../core/adapter/index.js';
import type { StepRecorder } from '../../core/telemetry/index.js';
import { LogitudeTracker, logitudeSearchUrl, logitudeShipmentUrl } from './logitude.js';
import { CARRIER, ORIAN, ORIAN_API } from './parser.js';

export { normalizeOrianNumber, orianSearchKey, parseOrianSearch, parseOrianShipment } from './parser.js';
export { ORIAN_API };

/** The search the page sends, with its parameters in the page's order and an empty CAPTCHA answer. */
export const orianSearchUrl = (key: string): string => logitudeSearchUrl(ORIAN, key);

/** The details of the shipment a search listed, by its key. */
export const orianShipmentUrl = (securityKey: string): string => logitudeShipmentUrl(ORIAN, securityKey);

/** Orian's tenant of the Logitude tracker ([logitude.ts](logitude.ts)). */
export class OrianTracker extends LogitudeTracker {
  constructor(options: { fetcher?: typeof fetch; recorder?: StepRecorder; userAgent?: string } = {}) {
    super(ORIAN, options);
  }
}

export const adapter: AdapterFactory = (environment) => {
  const tracker = new OrianTracker({ fetcher: environment.fetcher, recorder: environment.recorder, userAgent: environment.userAgent });
  return {
    id: CARRIER, recordsSteps: true, steps: ['direct', 'retry'],
    track: (input, context) => tracker.fetch(input.number, context),
    recognize: (number, context) => tracker.recognize(number, context),
  };
};
