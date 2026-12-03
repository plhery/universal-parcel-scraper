import type { AdapterFactory } from '../../core/adapter/index.js';
import { ChallengeError, InvalidInputError } from '../../core/errors/index.js';
import { runSteps } from '../../core/runner/index.js';
import { decodeText, fetchBounded, userAgentOf } from '../../core/transport/index.js';
import { checkWaybill, parseUpdates, prefix, provider } from './parser.js';

const origin = 'https://sww.enxt.solutions';
const verification = /<(?:!doctype|html|head|body)\b|captcha|verify you are human/i;

export const adapter: AdapterFactory = environment => ({
  id: provider,
  recordsSteps: true,
  steps: ['direct'],
  async track(input, context = {}) {
    const serial = /^(?:501[\s-]?)?(\d{8})$/.exec(input.number.trim())?.[1];
    if (!serial) throw new InvalidInputError(provider, 'Enter a Silk Way West air waybill beginning with 501');
    const headers = {
      Accept: 'application/json, text/plain, */*', 'No-Auth': 'True',
      Referer: `${origin}/enxt/iframe/track-and-trace/${prefix}-${serial}`, 'User-Agent': userAgentOf(environment.userAgent),
    };

    return runSteps({
      carrier: provider, recorder: environment.recorder, signal: context.signal, budgetMs: context.budgetMs ?? 15_000,
    }, [{
      id: 'direct',
      async run({ signal, remainingMs }) {
        const deadline = Date.now() + remainingMs;
        const get = async (url: string, allowHttpStatuses: number[]) => {
          const { response, bytes } = await fetchBounded(url, { signal, headers }, {
            provider, fetcher: environment.fetcher, timeoutMs: Math.max(1, deadline - Date.now()), maxBytes: 600_000, allowHttpStatuses,
          });
          const body = decodeText(bytes);
          if (response.status === 403 || verification.test(body)) throw new ChallengeError(provider, 'Silk Way West refused the air waybill search');
          return { status: response.status, body };
        };
        // The tracker asks for the waybill first and then for its status updates, as the page does.
        const waybill = await get(`${origin}/api/TrackAndTrace/${prefix}-${serial}`, [403, 404]);
        checkWaybill(waybill.body, serial, waybill.status);
        const query = new URLSearchParams({ prefix, serial });
        const updates = await get(`${origin}/api/Messages/GetFSUData?${query.toString()}`, [403]);
        return parseUpdates(updates.body);
      },
    }]);
  },
});
