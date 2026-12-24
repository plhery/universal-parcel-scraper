import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { viewerText } from '../../testing/viewerText.js';
import { adapter, LOOKUP, PAGE } from './adapter.js';
import { optimusNonce, optimusScripts, optimusStage, parseOptimusReply } from './parser.js';

const fixture = (name: string) => readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8');
const found = fixture('found.json');
const missing = fixture('not-found.json');
const reply = JSON.parse(found);
const withAwb = (fields: Record<string, unknown>) => JSON.stringify({ ...reply, ...fields });
const environment = (fetcher: typeof fetch) => ({ fetcher, recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });
const BUNDLE = 'https://optimuscourier.ro/wp-content/litespeed/js/0123abcd.js';
const page = `<html><body><script data-optimized="1" type="litespeed/javascript" data-src="${BUNDLE}?ver=c9789"></script></body></html>`;
const bundle = (nonce: string) => `;(function(){'use strict';var AJAX_URL='https://optimuscourier.ro/wp-admin/admin-ajax.php';var NONCE='${nonce}';}())`;

/** A tracker site: the page, its bundle with the nonce, and the action answering with `answer` for the nonce it takes. */
function site(answer: string, nonces: string[] = ['8f8927126c']) {
  let served = 0;
  return vi.fn<typeof fetch>().mockImplementation(async (url, init) => {
    if (String(url).split('?', 1)[0] === PAGE) return new Response(page, { status: 200 });
    if (String(url) === BUNDLE) return new Response(bundle(nonces[Math.min(served++, nonces.length - 1)]!), { status: 200 });
    const form = init!.body as FormData;
    return new Response(form.get('nonce') === nonces.at(-1) ? answer : '{"error":403,"error_message":"Sesiune invalida. Reincarcati pagina."}', { status: 200 });
  });
}

describe('Optimus Courier', () => {
  it('reads the scans newest first at their wall clocks, once each, staged by their Romanian wording', () => {
    const result = parseOptimusReply(found, ' 9000000017 ');
    expect(result.events!.map(({ local_time, description, stage }) => [local_time, description, stage])).toEqual([
      ['2026-03-13T11:47:00', 'Livrat', 'delivered'],
      ['2026-03-13T08:05:00', 'In livrare', 'out_for_delivery'],
      ['2026-03-12T16:40:00', 'Preluat de curier', 'accepted'],
      ['2026-03-12T09:15:00', 'AWB emis', 'registered'],
    ]);
    expect(result).toMatchObject({ status: 'delivered', current_stage: 'delivered', current_stage_source: 'carrier_map', provider_code: '4',
      last_status_text: 'Livrat', last_update: null, last_update_local: '2026-03-13T11:47:00', expected_delivery: null });
    expect(result.events!.every((event) => !event.time && !event.location)).toBe(true);
  });

  it('reads the recipient’s town and county as the address, and keeps them from viewers', () => {
    const result = parseOptimusReply(found, '9000000017');
    expect(result.receiver_address).toBe('Example Town, Example County');
    expect(viewerText(result)).not.toContain('Example Town');
    expect(parseOptimusReply(withAwb({ destinatar_localitate: '', destinatar_judet: null }), '9000000017')).not.toHaveProperty('receiver_address');
  });

  it('reads the day-first dates Romanian trackers write, and the stage of the newest staged scan when the status name says none', () => {
    const result = parseOptimusReply(withAwb({ status_name: 'Status necunoscut', history: [
      { date: '12.03.2026 09:15', title: 'Comanda inregistrata' }, { date: '13/03/2026 8:05:30', title: 'Colet în tranzit' },
      { date: '13-03-2026', title: 'Mesaj nou' }] }), '9000000017');
    expect(result.events!.map(({ local_time, stage }) => [local_time, stage])).toEqual([
      ['2026-03-13', undefined], ['2026-03-13T08:05:30', 'in_transit'], ['2026-03-12T09:15:00', 'registered']]);
    expect(result).toMatchObject({ status: 'in_transit', current_stage: 'in_transit', last_status_text: 'Status necunoscut' });
    expect(['Nelivrat - destinatar absent', 'Retur livrat la expeditor', 'Expediere anulată', 'Avizat', 'În curs de livrare'].map(optimusStage))
      .toEqual(['failed_attempt', 'returned', 'exception', 'failed_attempt', 'out_for_delivery']);
  });

  it('reads error 2 as not found, an AWB without scans as no history, and a refusal or another AWB as inconclusive', () => {
    expect(() => parseOptimusReply(missing, '9000000001')).toThrow(expect.objectContaining({ kind: 'not_found' }));
    expect(() => parseOptimusReply(withAwb({ history: [] }), '9000000017')).toThrow(expect.objectContaining({ name: 'NoHistoryError' }));
    expect(() => parseOptimusReply(found, '9000000025')).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    expect(() => parseOptimusReply('{"error":403,"error_message":"Sesiune invalida. Reincarcati pagina."}', '9000000017'))
      .toThrow(expect.objectContaining({ kind: 'indeterminate' }));
  });

  it('refuses a browser check and replies it cannot read', () => {
    expect(() => parseOptimusReply('<html><title>Just a moment...</title></html>', '9000000017')).toThrow(expect.objectContaining({ kind: 'challenge' }));
    for (const body of ['<html></html>', '[]', withAwb({ awb_nr: null }), withAwb({ history: {} }), withAwb({ history: ['x'] }), withAwb({ status_id: 'livrat' }),
      withAwb({ history: [{ date: 'ieri', title: 'Livrat' }] }), withAwb({ history: [{ date: '30.02.2026 10:00', title: 'Livrat' }] })]) {
      expect(() => parseOptimusReply(body, '9000000017'), body.slice(0, 60)).toThrow(expect.objectContaining({ kind: 'schema' }));
    }
  });

  it('finds the nonce LiteSpeed prints into the page’s script bundle', () => {
    expect(optimusScripts(page, 'https://optimuscourier.ro')).toEqual([BUNDLE]);
    expect(optimusNonce(bundle('5e377e6575'))).toBe('5e377e6575');
    expect(optimusNonce(page)).toBeNull();
  });

  it('posts the AWB with the page’s nonce, keeps the nonce, and takes a fresh page’s when the tracker refuses it', async () => {
    const fetcher = site(missing, ['8f8927126c']);
    const tracker = adapter(environment(fetcher));
    await expect(tracker.track({ number: '9000 0000 01' })).rejects.toMatchObject({ kind: 'not_found' });
    expect(fetcher.mock.calls.map(([url]) => String(url))).toEqual([PAGE, BUNDLE, LOOKUP]);
    const form = fetcher.mock.calls[2]![1]!.body as FormData;
    expect(Object.fromEntries(form.entries())).toEqual({ action: 'awb_track', nonce: '8f8927126c', awb_nr: '9000000001' });
    await expect(tracker.recognize!('9000000001')).resolves.toEqual({ known: false });
    expect(fetcher.mock.calls).toHaveLength(4);

    const nonces = ['5e377e6575'];
    const renewed = site(found, nonces);
    const later = adapter(environment(renewed));
    await expect(later.track({ number: '9000000017' })).resolves.toMatchObject({ current_stage: 'delivered' });
    nonces.push('8f8927126c');
    await expect(later.track({ number: '9000000017' })).resolves.toMatchObject({ current_stage: 'delivered' });
    expect(renewed.mock.calls.map(([url]) => String(url))).toEqual([PAGE, BUNDLE, LOOKUP, LOOKUP, PAGE, BUNDLE, LOOKUP]);
    await expect(later.recognize!('9000000017')).resolves.toMatchObject({ known: true });
  });

  it('asks for the page by the AWB’s link, rendered anew, when the cached page’s nonce is refused, and stops there', async () => {
    const urls = (fetcher: ReturnType<typeof site>) => fetcher.mock.calls.map(([url]) => String(url).replace(/&_=\d{13}$/, '&_=now'));
    const linked = `${PAGE}?awb_nr=9000000017&_=now`;
    const cached = site(found, ['5e377e6575', '8f8927126c']);
    const tracker = adapter(environment(cached));
    await expect(tracker.track({ number: '9000000017' })).resolves.toMatchObject({ current_stage: 'delivered' });
    expect(urls(cached)).toEqual([PAGE, BUNDLE, LOOKUP, linked, BUNDLE, LOOKUP]);
    await expect(tracker.track({ number: '9000000017' })).resolves.toMatchObject({ current_stage: 'delivered' });
    expect(cached.mock.calls).toHaveLength(7);

    const refused = site(found, ['5e377e6575', '5e377e6575', '8f8927126c']);
    await expect(adapter(environment(refused)).track({ number: '9000000017' })).rejects.toMatchObject({ kind: 'indeterminate' });
    expect(urls(refused)).toEqual([PAGE, BUNDLE, LOOKUP, linked, BUNDLE, LOOKUP]);
  });

  it('refuses other input and reads a throttle and another HTTP answer apart', async () => {
    const tracker = adapter(environment(site(missing)));
    for (const number of ['900', '9000000017;1', 'ABCDEFGH']) {
      await expect(tracker.track({ number }), number).rejects.toMatchObject({ kind: 'invalid_input' });
    }
    const throttled = vi.fn<typeof fetch>().mockResolvedValue(new Response('', { status: 429 }));
    await expect(adapter(environment(throttled)).track({ number: '9000000017' })).rejects.toMatchObject({ kind: 'rate_limited' });
    const moved = vi.fn<typeof fetch>().mockResolvedValue(new Response('', { status: 302, headers: { Location: '/wp-login.php' } }));
    await expect(adapter(environment(moved)).track({ number: '9000000017' })).rejects.toMatchObject({ kind: 'transport' });
    const bare = vi.fn<typeof fetch>().mockResolvedValue(new Response('<html><body></body></html>', { status: 200 }));
    await expect(adapter(environment(bare)).track({ number: '9000000017' })).rejects.toMatchObject({ kind: 'schema' });
  });
});
