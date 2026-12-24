import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { trackingNumberForLink } from '../../core/catalog/index.js';
import { carrierIdFromName } from '../../core/catalog/hints.js';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { viewerText } from '../../testing/viewerText.js';
import { adapter, HabaTracker, parseHabaReply } from './adapter.js';
import { habaNumber } from './number.js';

const fixture = (name: string) => readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8');
// The public example's reply, and the tracker's answer for a made-up number.
const SAMPLE = 'HTL-2026-55410';
const FOUND = fixture('HTL-2026-55410.json');
const NOT_FOUND = fixture('not-found.json');
const UNKNOWN = 'HTL-2020-00001';
const reply = (body: string, init: ResponseInit = {}) => new Response(body, { status: 200, headers: { 'Content-Type': 'application/json' }, ...init });
const environment = (fetcher: typeof fetch) => ({ fetcher, recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });

describe('Haba Trans Logistique', () => {
  it('takes the firm’s names', () => {
    for (const name of ['Haba Trans Logistique', 'Haba Trans']) expect(carrierIdFromName(name), name).toBe('haba-trans');
  });

  it('asks the tracker as its page does and reads a delivered shipment newest first', async () => {
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async () => reply(FOUND));
    const result = await adapter(environment(fetcher)).track({ number: 'HTL202655410' });
    expect(String(fetcher.mock.calls[0]![0])).toBe(`https://haba-trans.ca/api/track/${SAMPLE}`);
    expect(fetcher.mock.calls[0]![1]).toMatchObject({ method: 'GET', redirect: 'manual', headers: { Referer: `https://haba-trans.ca/suivi/${SAMPLE}` } });
    expect(result).toMatchObject({ status: 'delivered', current_stage: 'delivered', provider_code: 'Livré', last_status_text: 'Livré',
      last_update: '2026-08-19T16:36:07.846Z', expected_delivery: null, destination_country: 'CI', weight_kg: 6.2 });
    expect(result.events!.map((event) => [event.description, event.stage])).toEqual([
      ['Livré', 'delivered'], ['En livraison', 'out_for_delivery'], ['En dédouanement', 'customs'], ['Arrivé à Abidjan', 'in_transit'],
      ['En transit', 'in_transit'], ['Reçu au Québec', 'accepted'], ['En attente', 'registered'],
    ]);
  });

  it('reads the recipient as the tracker masks the name, with the city, and never the sender', () => {
    const found = JSON.parse(FOUND) as Record<string, unknown>;
    const result = parseHabaReply(found, SAMPLE);
    expect(result).toMatchObject({ receiver_name: 'Invente I******', receiver_address: 'Abidjan' });
    expect(viewerText(result)).not.toContain('Invente');
    expect(JSON.stringify(result)).not.toMatch(/Exemple|000/);
    for (const other of [{ recipient: null, destination_city: null }, { recipient: { name: '****' }, destination_city: '-' }]) {
      const bare = parseHabaReply({ ...found, ...other }, SAMPLE);
      for (const name of ['receiver_name', 'receiver_address', 'destination_country']) expect(bare, name).not.toHaveProperty(name);
    }
  });

  it('keeps the estimate of a shipment on its way, a note beside its status, and a repeated change once', () => {
    const found = JSON.parse(FOUND) as Record<string, unknown> & { history: Record<string, unknown>[] };
    const history = [...found.history.slice(0, 3), found.history[2]!, { status: 'Problème / Retenu en douane', note: 'Facture demandée', at: '2026-08-12T10:00:00-04:00' }];
    const result = parseHabaReply({ ...found, weight_kg: null, status: 'Problème / Retenu en douane', history }, SAMPLE);
    expect(result).not.toHaveProperty('weight_kg');
    expect(result).toMatchObject({ status: 'exception', expected_delivery: '2026-09-01', last_update: '2026-08-12T10:00:00-04:00' });
    expect(result.events!.map((event) => event.description)).toEqual(['Problème / Retenu en douane: Facture demandée', 'En transit', 'Reçu au Québec', 'En attente']);
  });

  it('reads the tracker’s own not-found answer as not found, and nothing else', async () => {
    const answers: [Response, string][] = [
      [reply(NOT_FOUND, { status: 404 }), 'not_found'],
      [reply('{"detail":"Not Found"}', { status: 404 }), 'transport'],
      [reply('<html>Not Found</html>', { status: 404 }), 'transport'],
      [reply('{"detail":"Internal error"}', { status: 500 }), 'transport'],
      [reply('<!DOCTYPE html><title>Just a moment...</title><script src="/cdn-cgi/challenge-platform/h/b/orchestrate"></script>'), 'challenge'],
      [new Response('', { status: 403, headers: { 'cf-mitigated': 'challenge' } }), 'challenge'],
      [reply('{}', { status: 429, headers: { 'Retry-After': '30' } }), 'rate_limited'],
      [reply('not json'), 'schema'],
      [reply(FOUND.replace(SAMPLE, 'HTL-2026-55411')), 'schema'],
      [reply(FOUND.replace('"at": "2026-08-19T16:36:07.846319+00:00"', '"at": "2026-08-19 16:36"')), 'schema'],
      [reply(FOUND.replace('"2026-09-01"', '"2026-02-30"')), 'schema'],
      [reply('[]'), 'schema'],
    ];
    for (const [response, kind] of answers) {
      const fetcher = vi.fn<typeof fetch>().mockImplementation(async () => response.clone());
      await expect(new HabaTracker({ fetcher }).fetch(UNKNOWN, { budgetMs: 5000 }), kind).rejects.toMatchObject({ kind });
    }
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async () => reply(NOT_FOUND, { status: 404 }));
    await expect(adapter(environment(fetcher)).recognize!(UNKNOWN)).resolves.toEqual({ known: false });
  });

  it('sends nothing for a number the tracker would not hold, and gives a stored number its hyphens back', async () => {
    const fetcher = vi.fn<typeof fetch>();
    for (const number of ['', 'HTL-2026-123', 'HTL-26-12345', 'XTL-2026-12345', 'HTL-2026-123456789', `${SAMPLE},${SAMPLE}`]) {
      await expect(adapter(environment(fetcher)).track({ number }), number).rejects.toMatchObject({ kind: 'invalid_input' });
    }
    expect(fetcher).not.toHaveBeenCalled();
    expect(habaNumber('htl-2026-88491')).toBe('HTL-2026-88491');
    expect(trackingNumberForLink('haba-trans', 'HTL202655410')).toBe(SAMPLE);
  });
});
