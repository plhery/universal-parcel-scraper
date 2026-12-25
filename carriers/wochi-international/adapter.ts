import type { AdapterFactory } from '../../core/adapter/index.js';
import { HualeiTracker, type HualeiTenant } from '../gzyl/hualei.js';
import { isWochiNotice, wochiStage } from './status.js';

/** Wochi International Logistics's tenant of the Hualei platform, which answers over plain HTTP only. */
export const ORIGIN = 'http://175.178.67.204:8082';

/** Wochi writes Shenzhen, where its flights take off, as "SZ", Eswatini's country code. */
const splitWochiRow = (content: string, location: string) => ({ content, location: location.trim() === 'SZ' ? 'Shenzhen' : location });

/**
 * The tenant names no number shape or partner of its own. Its map stages the wordings its records carry, reads the
 * flight booked for the parcel as a notice and leaves the rest to the shared rules. Every row is on the platform's
 * Beijing clock, the GOFO scans it relays in the United States too: it has written some down hours before a clock there
 * reached them. A row at midnight, as the flight booked for the parcel, gives its day alone.
 */
export const TENANT: HualeiTenant = { carrier: 'wochi-international', provider: 'Wochi International Logistics', origin: ORIGIN, stage: wochiStage,
  clock: (row) => (row.clock.endsWith(' 00:00:00') ? 'day' : 'platform'),
  notice: (_code, wording) => isWochiNotice(wording), split: splitWochiRow };

export const adapter: AdapterFactory = (environment) => {
  const tracker = new HualeiTracker(TENANT, { fetcher: environment.fetcher, recorder: environment.recorder, userAgent: environment.userAgent });
  return {
    id: 'wochi-international', recordsSteps: true, steps: ['direct', 'retry'],
    track: (input, context) => tracker.fetch(input.number, context),
    recognize: (number, context) => tracker.recognize(number, context),
  };
};
