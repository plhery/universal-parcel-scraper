import type { AdapterFactory } from '../../core/adapter/index.js';
import { TracePortalTracker, type TracePortal } from '../asiana-cargo/tracePortal.js';

/** AirZeta's cargo portal, Asiana's portal on AirZeta's host and records. */
export const AIRZETA: TracePortal = { provider: 'airzeta', name: 'AirZeta', origin: 'https://portal.airzetacargo.com', prefix: '994' };

export const adapter: AdapterFactory = (environment) => {
  const tracker = new TracePortalTracker(AIRZETA, { fetcher: environment.fetcher, recorder: environment.recorder, userAgent: environment.userAgent });
  return {
    id: AIRZETA.provider, recordsSteps: true, steps: ['direct', 'retry'],
    track: (input, context) => tracker.fetch(input.number, context),
  };
};
