import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { carrierIdFromName } from '../../core/catalog/hints.js';
import { detectCarrierMatch, parseTrackingInput } from '../../core/detection/index.js';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { adapter, TENANT } from './adapter.js';

// A made-up AWB in the platform's letters and digits.
const NUMBER = 'CMTEST0047';
// Another courier's synthetic pages on the platform, with this AWB for theirs and, unless kept, this courier's account.
const page = (name: string, keepCourier = false) => {
  const html = readFileSync(new URL(`../sinapseria/fixtures/${name}`, import.meta.url), 'utf8')
    .replaceAll(/SNP\d+/g, NUMBER);
  return keepCourier ? html : html.replaceAll('appcont=17&', `appcont=${TENANT.appcont}&`).replace(/<title>[^<]*/, '<title>Strongo by KLG');
};
const reply = (body: string) => new Response(body, { headers: { 'Content-Type': 'text/html; charset=utf-8' } });
const environment = (fetcher: typeof fetch) => ({ fetcher, recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });
const answering = (body: string) => adapter(environment(vi.fn<typeof fetch>().mockResolvedValue(reply(body))));

describe('Strongo by KLG', () => {
  it('takes the courier\'s names, claims no shape and reads the AWB out of a link to its tracker', () => {
    for (const name of ['Strongo by KLG', 'Strongo', 'KLG Strongo']) expect(carrierIdFromName(name), name).toBe('strongo');
    expect(detectCarrierMatch(NUMBER).candidates ?? []).not.toContain('strongo');
    expect(parseTrackingInput(`https://app.couriermanager.eu/cscourier/Main?tracking=true&appcont=3070&onlyCodes=false&awbno=${NUMBER}`))
      .toMatchObject({ trackingNumber: NUMBER, carrier: 'strongo' });
  });

  it('asks its own account on the platform for the whole AWB and reads the history on wall clocks', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValueOnce(reply(page('found.html')));
    const result = await adapter(environment(fetcher)).track({ number: ` ${NUMBER.toLowerCase()} ` });
    expect(result).toMatchObject({ current_stage: 'failed_attempt', last_update: null });
    expect(result.events!.length).toBeGreaterThan(1);
    expect(result.events!.every((event) => event.local_time && !event.time)).toBe(true);
    expect(fetcher.mock.calls.map(([url, init]) => [String(url), init?.redirect]))
      .toEqual([[`https://app.couriermanager.eu/cscourier/Main?tracking=true&appcont=3070&onlyCodes=false&awbno=${NUMBER}`, 'manual']]);
  });

  it('reads the bare search page as not found, and a page for another account as indeterminate', async () => {
    await expect(answering(page('not-found.html')).track({ number: NUMBER })).rejects.toMatchObject({ kind: 'not_found' });
    await expect(answering(page('not-found.html')).recognize!(NUMBER)).resolves.toEqual({ known: false });
    await expect(answering(page('found.html', true)).track({ number: NUMBER })).rejects.toMatchObject({ kind: 'indeterminate' });
  });

  it('sends nothing for an AWB the tracker cannot be asked for', async () => {
    const fetcher = vi.fn<typeof fetch>();
    for (const number of ['ABCDEFGH', 'A1', 'A1'.repeat(21)]) {
      await expect(adapter(environment(fetcher)).track({ number }), number).rejects.toMatchObject({ kind: 'invalid_input' });
    }
    expect(fetcher).not.toHaveBeenCalled();
  });
});
