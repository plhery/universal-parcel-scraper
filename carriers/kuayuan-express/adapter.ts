import { accepted, recognizeFromLookup, type AdapterFactory } from '../../core/adapter/index.js';
import { trustingExpiredCertificate } from '../../core/transport/expiredCertificate.js';
import { KUAYUAN, normalizeKuayuanNumber } from './parser.js';
import { RetomsTracker, type RetomsTrackerOptions } from './retoms.js';

export { KUAYUAN_API } from './parser.js';

/**
 * The certificate kuayuanexpress.com.cn still sends past its expiry, by its SHA-256 fingerprint. A renewed
 * certificate verifies as usual and needs no change here.
 */
const SERVED_CERTIFICATE = { host: 'kuayuanexpress.com.cn',
  fingerprint256: 'B2:B3:6E:23:04:4F:44:3F:B5:AA:52:73:1D:C2:CA:92:08:54:EB:24:72:BE:62:34:89:03:17:69:71:E3:F8:18' };
const trustingServed = trustingExpiredCertificate(SERVED_CERTIFICATE);

export class KuayuanTracker extends RetomsTracker {
  /** The tracker is read trusting the certificate it still serves past its expiry, over the global fetch or a host's own fetcher. */
  constructor(options: RetomsTrackerOptions = {}) { super(KUAYUAN, { ...options, fetcher: trustingServed(options.fetcher) }); }
}

export const adapter: AdapterFactory = (environment) => {
  const tracker = new KuayuanTracker({ fetcher: environment.fetcher, recorder: environment.recorder, userAgent: environment.userAgent });
  return {
    id: 'kuayuan-express', recordsSteps: true, steps: ['direct', 'retry'],
    track: (input, context) => tracker.fetch(input.number, context),
    recognize: (number, context) => recognizeFromLookup(() => tracker.fetch(number, context),
      () => accepted(() => normalizeKuayuanNumber(number))),
  };
};
