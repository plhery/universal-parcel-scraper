import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { carrierIdFromName } from '../../core/catalog/hints.js';
import { detectCarrierMatch, parseTrackingInput } from '../../core/detection/index.js';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { adapter, TENANT } from './adapter.js';

// A made-up number in the platform's letters and digits.
const NUMBER = 'A0000TEST0033';
// Another courier's pages on the platform, with this number in the search form and, unless kept, this courier's name.
const page = (name: string, keepCourier = false) => {
  const html = readFileSync(new URL(`../mundi-express/fixtures/${name}`, import.meta.url), 'utf8')
    .replace(/(txtIdSeguimiento" type="text" value=")[^"]*/, `$1${NUMBER}`);
  return keepCourier ? html : html.replace(/(<span id="lblAgencia">)[^<]*/, `$1${TENANT.agency}`);
};
const reply = (body: string) => new Response(body, { headers: { 'Content-Type': 'text/html; charset=utf-8' } });
const environment = (fetcher: typeof fetch) => ({ fetcher, recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });
const answering = (body: string) => adapter(environment(vi.fn<typeof fetch>().mockResolvedValue(reply(body))));

describe('Paquexpress Urgente', () => {
  it('takes the courier\'s names, claims no shape and reads the number out of a link to its tracker', () => {
    for (const name of ['Paquexpress Urgente', 'Paquexpress', 'Paquexpress Urgente, S.L.']) expect(carrierIdFromName(name), name).toBe('paquexpress-urgente');
    expect(detectCarrierMatch(NUMBER).candidates ?? []).not.toContain('paquexpress-urgente');
    expect(parseTrackingInput(`https://paquexpressurgente.factapp.es/IRIS/Seguimiento?s=${NUMBER}`)).toMatchObject({ trackingNumber: NUMBER, carrier: 'paquexpress-urgente' });
  });

  it('asks its own IRIS tenant for the whole number and reads the history on wall clocks', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValueOnce(reply(page('found.html')));
    const result = await adapter(environment(fetcher)).track({ number: ` ${NUMBER.toLowerCase()} ` });
    expect(result).toMatchObject({ current_stage: 'out_for_delivery', last_update: null });
    expect(result.events!.length).toBeGreaterThan(1);
    expect(result.events!.every((event) => event.local_time && !event.time)).toBe(true);
    expect(fetcher.mock.calls.map(([url, init]) => [String(url), init?.redirect]))
      .toEqual([[`https://paquexpressurgente.factapp.es/IRIS/Seguimiento?s=${NUMBER}`, 'manual']]);
  });

  it('reads the platform\'s alert as not found, and a page that names another courier as indeterminate', async () => {
    await expect(answering(page('not-found.html')).track({ number: NUMBER })).rejects.toMatchObject({ kind: 'not_found' });
    await expect(answering(page('not-found.html')).recognize!(NUMBER)).resolves.toEqual({ known: false });
    await expect(answering(page('found.html', true)).track({ number: NUMBER })).rejects.toMatchObject({ kind: 'indeterminate' });
  });

  it('sends nothing for a number the tracker cannot be asked for', async () => {
    const fetcher = vi.fn<typeof fetch>();
    for (const number of ['ABCDEFGH', 'A1', 'A1'.repeat(21)]) {
      await expect(adapter(environment(fetcher)).track({ number }), number).rejects.toMatchObject({ kind: 'invalid_input' });
    }
    expect(fetcher).not.toHaveBeenCalled();
  });
});
