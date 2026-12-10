import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { adapter, normalizeSkynetFrNumber, parseSkynetFrPage, SkynetFrTracker, skynetFrLookup, skynetFrStage } from './adapter.js';

const fixture = (name: string) => readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8');
const delivered = fixture('delivered.html');
const missing = fixture('not-found.html');
const NUMBER = 'FR000421525HD';
const html = (body: string, status = 200) => () => new Response(body, { status, headers: { 'Content-Type': 'text/html; charset=utf-8' } });
const environment = (fetcher: typeof fetch) => ({ fetcher, recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });
const row = (day: string, clock: string, french: string, english: string, station = '', note = 'Exemple') => `<tr>
	<td>${day}</td>
	<td>${clock}</td>
	<td class="label-statuts-tracking"><span class="label-statuts">${french}</span> / <i class="label-statuts">${english}</i></td>
	<td>${station}</td>
	<td>${note}</td>
</tr>`;
const page = (rows: readonly string[]) => `<div id="wrap-pannel-tracking"><table class="table table-striped">
	<tr><th>DATE</th><th>HEURE</th><th>STATUTS / STATUTES</th><th>STATION</th><th>INFO</th></tr>
${rows.join('\n')}
</table></div>`;

describe('SkyNet France pages', () => {
  it("reads the public sample's rows newest first, without the notes", () => {
    const result = parseSkynetFrPage(delivered, NUMBER);
    expect(result.events!.map(({ local_time, description, location, stage, stage_source }) =>
      [local_time, description, location ?? null, stage ?? null, stage_source ?? null])).toEqual([
      ['2022-03-18T07:21:00', 'Expedition livrée', null, 'delivered', 'carrier_map'],
      ['2022-03-18T07:20:00', 'Livraison en cours', null, 'out_for_delivery', 'carrier_map'],
      ['2022-03-17T16:04:00', 'Arrivée centre de tri', 'PAR', 'in_transit', 'carrier_map'],
      ['2022-03-10T23:57:00', 'En cours de prise en charge', 'FRANCE', 'registered', 'carrier_map'],
    ]);
    expect(result).toEqual({ status: 'delivered', current_stage: 'delivered', current_stage_source: 'carrier_map',
      provider_code: 'Expedition livrée', last_status_text: 'Expedition livrée', last_update: null,
      last_update_local: '2022-03-18T07:21:00', expected_delivery: null, events: result.events });
    expect(JSON.stringify(result)).not.toMatch(/Tmz|Fait sign|Scan pda|Asn/);
  });

  it('stages an unmapped status by its English then French wording, and keeps rows on one clock in order', () => {
    const result = parseSkynetFrPage(page([
      row('19/03/2022', '10:00', 'Statut exemple', 'Example notice'),
      row('19/03/2022', '10:00', 'Livrée au destinataire', 'Shipment delivered', 'LYS'),
    ]), NUMBER);
    expect(result.events!.map(({ description, location, stage }) => [description, location ?? null, stage ?? null])).toEqual([
      ['Statut exemple', null, null], ['Livrée au destinataire', 'LYS', 'delivered'],
    ]);
    // A newer row without a stage leaves the parcel's stage unknown.
    expect(result).toMatchObject({ status: 'unknown', last_status_text: 'Statut exemple' });
    expect(skynetFrStage('Statut exemple', 'Example notice')).toBeNull();
  });

  it('reads the panel without a table as not found, a bot check as such and other pages as schema errors', () => {
    expect(() => parseSkynetFrPage(missing, 'FR000421599HD')).toThrow(expect.objectContaining({ kind: 'not_found' }));
    expect(() => parseSkynetFrPage('<html><title>Just a moment...</title></html>', NUMBER)).toThrow(expect.objectContaining({ kind: 'challenge' }));
    for (const body of ['<html></html>', page([]), page([row('30/02/2022', '10:00', 'Livraison en cours', 'Delivery in progress')]),
      page([row('18/03/2022', '25:00', 'Livraison en cours', 'Delivery in progress')]), page([row('18/03/2022', '10:00', '', '')]),
      page(Array.from({ length: 301 }, () => row('18/03/2022', '10:00', 'Livraison en cours', 'Delivery in progress')))]) {
      expect(() => parseSkynetFrPage(body, NUMBER), body.slice(-160)).toThrow(expect.objectContaining({ kind: 'schema' }));
    }
  });

  it('takes 6 to 30 letters and digits without spaces or hyphens', () => {
    expect(normalizeSkynetFrNumber(' fr0004-21525 hd ')).toBe(NUMBER);
    for (const other of ['FR12', 'ABCDEFGH', '1'.repeat(31)]) {
      expect(() => normalizeSkynetFrNumber(other), other).toThrow(expect.objectContaining({ kind: 'invalid_input' }));
    }
  });
});

describe('SkyNet France tracker', () => {
  const tracker = (answer: () => Response) => {
    const fetcher = vi.fn<typeof fetch>(async (url, init) => {
      expect([String(url), init?.method]).toEqual([skynetFrLookup(NUMBER), 'GET']);
      return answer();
    });
    return { fetcher, tracker: new SkynetFrTracker({ fetcher, recorder: NOOP_RECORDER }) };
  };

  it('asks the tracking page for the waybill and reads its answers', async () => {
    expect(skynetFrLookup(NUMBER)).toBe(`https://www.skynetfrance.fr/tracking.php?par_awb=${NUMBER}&par_ref=&par_ref_dest=`);
    await expect(tracker(html(delivered)).tracker.fetch(NUMBER)).resolves.toMatchObject({ status: 'delivered' });
    await expect(tracker(html(missing)).tracker.fetch(NUMBER)).rejects.toMatchObject({ kind: 'not_found' });
    const { fetcher } = tracker(html(delivered));
    await expect(adapter(environment(fetcher)).track({ number: NUMBER })).resolves.toMatchObject({ status: 'delivered' });
  });

  it('reads refusals, limits and other statuses as such', async () => {
    await expect(tracker(html('', 429)).tracker.fetch(NUMBER)).rejects.toMatchObject({ kind: 'rate_limited' });
    await expect(tracker(html('', 403)).tracker.fetch(NUMBER)).rejects.toMatchObject({ kind: 'challenge' });
    await expect(tracker(html('', 302)).tracker.fetch(NUMBER, { budgetMs: 2_000 })).rejects.toMatchObject({ kind: 'transport' });
  });

  it('asks nothing for a number the page would not search', async () => {
    const { fetcher, tracker: skynet } = tracker(html(delivered));
    await expect(skynet.fetch('FR12')).rejects.toMatchObject({ kind: 'invalid_input' });
    expect(fetcher).not.toHaveBeenCalled();
  });
});
