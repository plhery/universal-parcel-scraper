import type { AdapterFactory } from '../../core/adapter/index.js';
import { ChallengeError, InvalidInputError } from '../../core/errors/index.js';
import { runSteps } from '../../core/runner/index.js';
import { decodeText, fetchBounded, userAgentOf } from '../../core/transport/index.js';
import { parseTracking, provider } from './parser.js';

const origin = 'https://cargo.uralairlines.ru';
// The site sits behind Qrator, whose challenge is an HTML page.
const verification = /<(?:!doctype|html|head|body|script)\b|qrator|captcha/i;

export const adapter: AdapterFactory = environment => ({
  id: provider,
  recordsSteps: true,
  steps: ['direct'],
  async track(input, context = {}) {
    const serial = /^(?:262[\s-]?)?(\d{8})$/.exec(input.number.trim())?.[1];
    if (!serial) throw new InvalidInputError(provider, 'Enter a Ural Airlines air waybill beginning with 262');
    const awb = `262-${serial}`;

    return runSteps({
      carrier: provider, recorder: environment.recorder, signal: context.signal, budgetMs: context.budgetMs ?? 15_000,
    }, [{
      id: 'direct',
      async run({ signal, remainingMs }) {
        const { response, bytes } = await fetchBounded(`${origin}/api/cargo/${awb}`, {
          signal, headers: {
            Accept: 'application/json', Referer: `${origin}/services/tracking/`, 'User-Agent': userAgentOf(environment.userAgent),
          },
        }, { provider, fetcher: environment.fetcher, timeoutMs: remainingMs, maxBytes: 600_000, allowHttpStatuses: [401, 403, 404] });
        const body = decodeText(bytes);
        if (response.status === 401 || response.status === 403 || verification.test(body)) {
          throw new ChallengeError(provider, 'Ural Airlines Cargo requires verification');
        }
        return parseTracking(body, awb, response.status);
      },
    }]);
  },
});
