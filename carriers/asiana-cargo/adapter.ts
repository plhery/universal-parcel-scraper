import type { AdapterFactory } from '../../core/adapter/index.js';
import { TracePortalTracker, type TracePortal } from './tracePortal.js';

/** Asiana's cargo site, whose waybill trace reads the airline's own records. */
export const ASIANA_CARGO: TracePortal = { provider: 'asiana-cargo', name: 'Asiana Cargo', origin: 'https://www.asianacargo.com', prefix: '988' };

export const adapter: AdapterFactory = (environment) => {
  const tracker = new TracePortalTracker(ASIANA_CARGO, { fetcher: environment.fetcher, recorder: environment.recorder, userAgent: environment.userAgent });
  return {
    id: ASIANA_CARGO.provider, recordsSteps: true, steps: ['direct', 'retry'],
    track: (input, context) => tracker.fetch(input.number, context),
  };
};
