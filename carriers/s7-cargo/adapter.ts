import type { AdapterFactory } from '../../core/adapter/index.js';
import { ChallengeError, InvalidInputError } from '../../core/errors/index.js';
import { runSteps } from '../../core/runner/index.js';
import { decodeText, fetchBounded, userAgentOf } from '../../core/transport/index.js';
import { parseTracking, provider } from './parser.js';

const origin = 'https://cargo.s7.ru';
const verification = /<(?:!doctype|html|head|body)\b|captcha|verify you are human/i;

export const adapter: AdapterFactory = environment => ({
  id: provider,
  recordsSteps: true,
  steps: ['direct'],
  async track(input, context = {}) {
    const serial = /^(?:421[\s-]?)?(\d{8})$/.exec(input.number.trim())?.[1];
    if (!serial) throw new InvalidInputError(provider, 'Enter an S7 Cargo air waybill beginning with 421');
    const awb = `421-${serial}`;

    return runSteps({
      carrier: provider, recorder: environment.recorder, signal: context.signal, budgetMs: context.budgetMs ?? 15_000,
    }, [{
      id: 'direct',
      async run({ signal, remainingMs }) {
        const { response, bytes } = await fetchBounded(`${origin}/api/cargo-tracking/${awb}`, {
          signal, headers: {
            Accept: 'application/json, text/plain, */*', Referer: `${origin}/cargo-tracking?number=${awb}`,
            'User-Agent': userAgentOf(environment.userAgent),
          },
        }, { provider, fetcher: environment.fetcher, timeoutMs: remainingMs, maxBytes: 400_000, allowHttpStatuses: [403] });
        const body = decodeText(bytes);
        if (response.status === 403 || verification.test(body)) throw new ChallengeError(provider, 'S7 Cargo refused the air waybill search');
        return parseTracking(body, awb);
      },
    }]);
  },
});
