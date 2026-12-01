import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { carrierIdFromName } from '../../core/catalog/hints.js';
import { detectCarrierMatch, parseTrackingInput } from '../../core/detection/index.js';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { adapter, TENANT } from './adapter.js';

// A made-up AWB in the platform's letters and digits.
const NUMBER = 'CMTEST0051';
const LOGO = '<img style="height: 40px" src="logos/uc1282.png?v=1" class="logo">';
// Another courier's synthetic pages on the platform, with this AWB for theirs and, unless kept, this courier's account,
// under the platform's title, with the courier's logo unless left out.
const page = (name: string, { keepCourier = false, logo = true } = {}) => {
  const html = readFileSync(new URL(`../sinapseria/fixtures/${name}`, import.meta.url), 'utf8')
    .replaceAll(/SNP\d+/g, NUMBER);
  if (keepCourier) return html;
  return html.replaceAll('appcont=17&', `appcont=${TENANT.appcont}&`).replace(/<title>[^<]*/, '<title>Courier Manager')
    .replace(/(<a class="navbar-brand[^>]*>)/, logo ? `$1${LOGO}` : '$1');
};
const reply = (body: string) => new Response(body, { headers: { 'Content-Type': 'text/html; charset=utf-8' } });
const environment = (fetcher: typeof fetch) => ({ fetcher, recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });
const answering = (body: string) => adapter(environment(vi.fn<typeof fetch>().mockResolvedValue(reply(body))));

describe('Eco Courier', () => {
  it('takes the courier\'s names, claims no shape and reads the AWB out of a link to its tracker', () => {
    for (const name of ['Eco Courier', 'EcoCourier', 'Ecologic Courier']) expect(carrierIdFromName(name), name).toBe('eco-courier');
    expect(detectCarrierMatch(NUMBER).candidates ?? []).not.toContain('eco-courier');
    expect(parseTrackingInput(`https://app.couriermanager.eu/cscourier/Main?tracking=true&appcont=1372&onlyCodes=false&awbno=${NUMBER}`))
      .toMatchObject({ trackingNumber: NUMBER, carrier: 'eco-courier' });
  });

  it('asks its own account on the platform for the whole AWB and reads the history on wall clocks', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValueOnce(reply(page('found.html')));
    const result = await adapter(environment(fetcher)).track({ number: ` ${NUMBER.toLowerCase()} ` });
    expect(result).toMatchObject({ current_stage: 'failed_attempt', last_update: null });
    expect(result.events!.length).toBeGreaterThan(1);
    expect(result.events!.every((event) => event.local_time && !event.time)).toBe(true);
    expect(fetcher.mock.calls.map(([url, init]) => [String(url), init?.redirect]))
      .toEqual([[`https://app.couriermanager.eu/cscourier/Main?tracking=true&appcont=1372&onlyCodes=false&awbno=${NUMBER}`, 'manual']]);
  });

  it('reads its bare search page under the platform\'s title as not found when the page shows its logo', async () => {
    await expect(answering(page('not-found.html')).track({ number: NUMBER })).rejects.toMatchObject({ kind: 'not_found' });
    await expect(answering(page('not-found.html')).recognize!(NUMBER)).resolves.toEqual({ known: false });
  });

  it('keeps the platform\'s page without a courier\'s logo and a page for another account apart from not found', async () => {
    await expect(answering(page('not-found.html', { logo: false })).track({ number: NUMBER })).rejects.toMatchObject({ kind: 'transport' });
    await expect(answering(page('found.html', { keepCourier: true })).track({ number: NUMBER })).rejects.toMatchObject({ kind: 'indeterminate' });
  });

  it('sends nothing for an AWB the tracker cannot be asked for', async () => {
    const fetcher = vi.fn<typeof fetch>();
    for (const number of ['ABCDEFGH', 'A1', 'A1'.repeat(21)]) {
      await expect(adapter(environment(fetcher)).track({ number }), number).rejects.toMatchObject({ kind: 'invalid_input' });
    }
    expect(fetcher).not.toHaveBeenCalled();
  });
});
