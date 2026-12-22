import { accepted, recognizeFromLookup, type AdapterFactory, type TrackingContext } from '../../core/adapter/index.js';
import { isValidS10TrackingNumber } from '../../core/detection/s10.js';
import { InvalidInputError } from '../../core/errors/index.js';
import { runSteps } from '../../core/runner/index.js';
import { trustingExpiredCertificate } from '../../core/transport/expiredCertificate.js';
import { decodeText, fetchBounded, userAgentOf } from '../../core/transport/index.js';
import { parseTracking, provider } from './parser.js';

/**
 * The certificate cds.postaruba.com still sends past its expiry, Sectigo's for the host, by its SHA-256
 * fingerprint. A renewed certificate verifies as usual and needs no change here.
 */
const SERVED_CERTIFICATE = { host: 'cds.postaruba.com',
  fingerprint256: 'E9:21:04:84:AB:2E:0A:B7:21:A7:AE:61:C3:C1:E2:89:ED:B2:9C:77:07:1E:24:57:CF:2F:3C:27:EF:92:A7:16' };
const trustingServed = trustingExpiredCertificate(SERVED_CERTIFICATE);

/** The item code as Post Aruba's tracker takes it: an S10 code, or a UW customs label issued in Aruba. */
function itemCode(raw: string): string {
  const number = raw.trim().toUpperCase();
  if (!isValidS10TrackingNumber(number) && !/^UW\d{9}AW$/.test(number)) throw new InvalidInputError(provider, 'Enter a Post Aruba postal item code');
  return number;
}

export const adapter: AdapterFactory = environment => {
  // Over the global fetch or a host's own fetcher, the site is read trusting the certificate it still serves.
  const fetcher = trustingServed(environment.fetcher);
  const lookup = (raw: string, context: TrackingContext = {}) => {
    const number = itemCode(raw);
    return runSteps({ carrier: provider, recorder: environment.recorder, signal: context.signal, budgetMs: context.budgetMs ?? 15_000 }, [{
      id: 'direct',
      async run({ signal, remainingMs }) {
        const url = `https://cds.postaruba.com/ipswt/IPSWeb_item_events.aspx?itemid=${encodeURIComponent(number)}`;
        const { bytes } = await fetchBounded(url, {
          signal, headers: { 'User-Agent': userAgentOf(environment.userAgent) },
        }, { provider, timeoutMs: remainingMs, maxBytes: 512 * 1024, fetcher });
        return parseTracking(decodeText(bytes), number);
      },
    }]);
  };
  return {
    id: provider, recordsSteps: true, steps: ['direct'],
    track: (input, context) => lookup(input.number, context),
    recognize: (number, context) => recognizeFromLookup(() => lookup(number, context), () => accepted(() => itemCode(number))),
  };
};
