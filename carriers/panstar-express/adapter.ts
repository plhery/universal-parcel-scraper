import type { AdapterFactory } from '../../core/adapter/index.js';
import { ExpresswebTracker, expresswebTrackingUrl, type ExpresswebTenant } from '../gsm-nton/expressweb.js';
import { normalizeExpresswebNumber } from '../gsm-nton/parser.js';

/** PanStar International Express on expressWeb, under the forwarder code its sites' tracking forms open. */
export const PANSTAR_EXPRESS: ExpresswebTenant = { provider: 'panstar-express', name: 'PanStar International Express', fwdCode: 'PANE' };

export const normalizePanstarExpressNumber = (raw: string): string => normalizeExpresswebNumber(raw, PANSTAR_EXPRESS);

/** The tracing page for a bill under PanStar's forwarder code. */
export const panstarExpressTrackingUrl = (raw: string): string => expresswebTrackingUrl(PANSTAR_EXPRESS, normalizePanstarExpressNumber(raw));

export const adapter: AdapterFactory = (environment) => {
  const tracker = new ExpresswebTracker(PANSTAR_EXPRESS, { fetcher: environment.fetcher, recorder: environment.recorder, userAgent: environment.userAgent });
  return {
    id: PANSTAR_EXPRESS.provider, recordsSteps: true, steps: ['direct', 'retry'],
    track: (input, context) => tracker.fetch(input.number, context),
  };
};
