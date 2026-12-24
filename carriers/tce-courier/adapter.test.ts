import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { carrierIdFromName } from '../../core/catalog/hints.js';
import { statusMapAnswer } from '../../core/catalog/statusMaps.js';
import { parseTrackingInput } from '../../core/detection/index.js';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { viewerText } from '../../testing/viewerText.js';
import { adapter } from './adapter.js';
import { parseTcePage, tceWallClock } from './parser.js';
import { tceStage } from './status.js';

// The example the tracker's search box prints, a test order.
const NUMBER = '2000000';
const URL_FOR = `https://app.tceholding.ro/tms/trackings/review?id=${NUMBER}`;
const fixture = (name: string) => readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8');
const reply = (body: string, init: ResponseInit = {}, url = URL_FOR) => {
  const response = new Response(body, { headers: { 'Content-Type': 'text/html; charset=UTF-8' }, ...init });
  Object.defineProperty(response, 'url', { value: url });
  return response;
};
const environment = (fetcher: typeof fetch) => ({ fetcher, recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });
const answering = (body: string, init?: ResponseInit, url?: string) =>
  adapter(environment(vi.fn<typeof fetch>().mockResolvedValue(reply(body, init, url))));
const SECOND = `
                    <div class="row my-1">
                        <div class="col-4 text-end text-muted">Dată & oră:</div>
                        <div class="col-8">2023-10-14 09:10:00</div>
                    </div>
                    <div class="row my-1">
                        <div class="col-4 text-end text-muted">Status expediere:</div>
                        <div class="col-8">Comanda Livrata <code>(900)</code></div>
                    </div>
                    <div class="row my-1">
                        <div class="col-4 text-end text-muted">Descriere:</div>
                        <div class="col-8">Your shipment has been delivered.</div>
                    </div>`;

describe('TCE Courier', () => {
  it('takes the courier\'s names and reads the ID out of a link to its tracker', () => {
    for (const name of ['TCE Courier', 'TCE Curier', 'TCE Holding', 'TCE Worldwide Services']) expect(carrierIdFromName(name), name).toBe('tce-courier');
    expect(parseTrackingInput(URL_FOR)).toMatchObject({ trackingNumber: NUMBER, carrier: 'tce-courier' });
  });

  it('asks the tracker for the whole ID and reads the events on wall clocks with the destination\'s country and town', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValueOnce(reply(fixture('found.html')));
    const result = await adapter(environment(fetcher)).track({ number: ` ${NUMBER} ` });
    expect(fetcher.mock.calls.map(([url, init]) => [String(url), init?.redirect])).toEqual([[URL_FOR, 'manual']]);
    expect(result).toEqual({
      status: 'pending', current_stage: 'registered', current_stage_source: 'carrier_map',
      last_status_text: 'Your order has been created and will be validated after you print the labels.',
      last_update: null, last_update_local: '2023-10-13T14:55:49', expected_delivery: null, destination_country: 'RW', receiver_address: 'TEST',
      events: [{ local_time: '2023-10-13T14:55:49', description: 'Your order has been created and will be validated after you print the labels.',
        provider_code: '101', stage: 'registered', stage_source: 'carrier_map' }],
    });
  });

  it('reads the events of the chronological view newest first, staging a code it does not map by its description', () => {
    const html = fixture('found.html')
      .replace(/(id="chronological-view">[\s\S]*?Your order has been created[^<]*<\/div>\s*<\/div>)/, `$1${SECOND}`);
    const result = parseTcePage(html, NUMBER);
    expect(result.events?.map((event) => [event.local_time, event.provider_code, event.stage])).toEqual([
      ['2023-10-14T09:10:00', '900', 'delivered'], ['2023-10-13T14:55:49', '101', 'registered'],
    ]);
    expect(result).toMatchObject({ status: 'delivered', current_stage: 'delivered' });
  });

  it('keeps the town for the owner alone, and reads none from a destination without it', () => {
    const named = parseTcePage(fixture('found.html').replace('>TEST<', '>ORAȘ EXEMPLU<'), NUMBER);
    expect(named.receiver_address).toBe('ORAȘ EXEMPLU');
    expect(viewerText(named)).not.toContain('ORAȘ EXEMPLU');
    expect(parseTcePage(fixture('found.html').replace(/<li class="breadcrumb-item">TEST<\/li>/, ''), NUMBER)).not.toHaveProperty('receiver_address');
  });

  it('reads the alert as not found only on the page for the ID asked', async () => {
    await expect(answering(fixture('not-found.html')).track({ number: NUMBER })).rejects.toMatchObject({ kind: 'not_found' });
    await expect(answering(fixture('not-found.html')).recognize!(NUMBER)).resolves.toEqual({ known: false });
    await expect(answering(fixture('not-found.html'), {}, 'https://app.tceholding.ro/').track({ number: NUMBER }, { budgetMs: 2_000 }))
      .rejects.not.toMatchObject({ kind: 'not_found' });
  });

  it('keeps another shipment, a notice, another page, a cut page and a refused request apart from not found', async () => {
    const other = fixture('found.html').replace(`<div class="col-8 fw-bold">${NUMBER}</div>`, '<div class="col-8 fw-bold">2000009</div>');
    await expect(answering(other).track({ number: NUMBER })).rejects.toMatchObject({ kind: 'indeterminate' });
    const notice = fixture('not-found.html').replace('Expedierea căutată nu a fost gasită!', 'Serviciul este indisponibil.');
    await expect(answering(notice).track({ number: NUMBER })).rejects.toMatchObject({ kind: 'indeterminate' });
    await expect(answering('<html><head><title>TCE App</title></head><body><main></main></body></html>').track({ number: NUMBER }))
      .rejects.toMatchObject({ kind: 'schema' });
    await expect(answering(fixture('found.html').slice(0, 4000)).track({ number: NUMBER })).rejects.toMatchObject({ kind: 'schema' });
    await expect(answering('<html><head><title>Just a moment...</title></head><body></body></html>').track({ number: NUMBER }))
      .rejects.toMatchObject({ kind: 'challenge' });
    await expect(answering('', { status: 403 }).track({ number: NUMBER })).rejects.toMatchObject({ kind: 'challenge' });
    await expect(answering('', { status: 429 }).track({ number: NUMBER })).rejects.toMatchObject({ kind: 'rate_limited' });
    await expect(answering('', { status: 404 }).track({ number: NUMBER }, { budgetMs: 2_000 })).rejects.not.toMatchObject({ kind: 'not_found' });
  });

  it('lists a shipment without events as known without a history, and refuses an invalid event time', () => {
    const empty = fixture('found.html').replace(/(id="chronological-view">[\s\S]*?<div class="card-body">)[\s\S]*?(<\/div>\s*<\/div>\s*<div class="card my-3" id="carrier-view")/,
      '$1\n</div>\n$2');
    expect(() => parseTcePage(empty, NUMBER)).toThrow(expect.objectContaining({ kind: 'indeterminate', reason: 'listed' }));
    for (const text of ['2023-02-30 10:00:00', '13.10.2023 14:55', '2023-10-13 24:00:00']) {
      expect(() => tceWallClock(text), text).toThrow(expect.objectContaining({ kind: 'schema' }));
    }
  });

  it('stages its codes, and other events by their English description', () => {
    expect(statusMapAnswer({ carrier: 'tce-courier', providerCode: '101', description: 'Your order has been created and will be validated after you print the labels.' }))
      .toEqual({ kind: 'mapped', stage: 'registered' });
    expect(tceStage('999', 'Comanda Livrata', 'Your shipment has been delivered.')?.stage).toBe('delivered');
    expect(tceStage('999', 'Synthetic', '')).toBeNull();
  });

  it('sends nothing for an ID the tracker cannot be asked for', async () => {
    const fetcher = vi.fn<typeof fetch>();
    for (const number of ['ABC1234', '1234', '0200000', '1'.repeat(11)]) {
      await expect(adapter(environment(fetcher)).track({ number }), number).rejects.toMatchObject({ kind: 'invalid_input' });
    }
    expect(fetcher).not.toHaveBeenCalled();
  });
});
