import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { viewerText } from '../../testing/viewerText.js';
import { adapter, PAGE } from './adapter.js';
import { panduriStage, parsePanduriPage } from './parser.js';

const fixture = (name: string) => readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8');
const found = fixture('found.html');
const missing = fixture('not-found.html');
const AWB = 'DL8687400LIB';
const environment = (fetcher: typeof fetch) => ({ fetcher, recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });
const page = (rows: string, head = `<h2>${AWB}</h2>`) => `<html><body><div id="tracking-head">${head}</div>`
  + `<div id="holder-stare"><table><tbody>${rows}</tbody></table></div></body></html>`;
const row = (wording: string, date: string) => `<tr><td data-title="Oras">&nbsp;bucuresti</td><td data-title="Stare"><p class="text">${wording}</p></td>`
  + `<td data-title="Data"><small>${date}</small></td></tr>`;

describe('Poșta Panduri', () => {
  it('reads the current status and the history newest first at their wall clocks, staged by their wording, with the locker but not its directions', () => {
    const result = parsePanduriPage(found, AWB.toLowerCase());
    expect(result.events!.map(({ local_time, description, location, stage }) => [local_time, description, location, stage])).toEqual([
      ['2023-11-14T12:11:00', 'Predat in Pachetomat', 'Cluj-Napoca', 'ready_for_pickup'],
      ['2023-11-13T17:25:00', 'Predata in hub', undefined, 'in_transit'],
      ['2023-11-13T17:25:00', 'Preluata de curier de la comerciant', 'Bucuresti', 'accepted'],
      ['2023-11-13T15:14:00', 'Datele livrarii primite electronic', 'Bucuresti', 'registered'],
    ]);
    expect(result).toMatchObject({ status: 'out_for_delivery', current_stage: 'ready_for_pickup', current_stage_source: 'carrier_map',
      last_status_text: 'Predat in Pachetomat', last_update: null, last_update_local: '2023-11-14T12:11:00', expected_delivery: null,
      service_name: 'Click&Collect-Pachetomat', weight_kg: 2 });
    expect(result.delivery_carrier).toBeUndefined();
    expect(result.events!.every((event) => !event.time)).toBe(true);
    expect(result.pickup_point).toBe('Pachetomat Iulius Mall - Cluj-Napoca, Str Alexandru Vaida-Voevod 53B, Cluj-Napoca, jud. Cluj');
    expect(result).not.toHaveProperty('receiver_address');
    for (const dropped of ['Delissima', '0215390703']) expect(JSON.stringify(result)).not.toContain(dropped);
  });

  it('reads a home delivery’s destination as the recipient’s address, and a locker only while the parcel waits there', () => {
    const sentTo = (destination: string) => `<h2>${AWB}</h2><div class="head"><span class="muted">Destinatie: </span><strong>${destination}</strong></div>`;
    const delivered = row('Livrat la destinatar', 'joi, 08 ianuarie 2026 </small><small>10:33');
    const home = parsePanduriPage(page(delivered, sentTo('Str Exemplu 1, Exempleni, jud. Cluj')), AWB);
    expect(home.receiver_address).toBe('Str Exemplu 1, Exempleni, jud. Cluj');
    expect(home).not.toHaveProperty('pickup_point');
    expect(viewerText(home)).not.toMatch(/Exemplu/);
    const collected = parsePanduriPage(page(delivered, sentTo('Pachetomat Exemplu - Exempleni | Str Exemplu 1, Exempleni, jud. Cluj')), AWB);
    for (const field of ['pickup_point', 'receiver_address']) expect(collected).not.toHaveProperty(field);
  });

  it('names the courier LivrariOnline booked when it is another the catalog tracks, and reads the delivery estimate', () => {
    const booked = found.replace(/(Companie de curierat:\s*<strong[^>]*>)\s*Posta Panduri/, '$1 URGENT CARGUS')
      .replace('<div class="head">', '<div class="muted head">Estimare livrare:<strong>miercuri, 15 noiembrie 2023 </strong></div><div class="head">');
    expect(parsePanduriPage(booked, AWB)).toMatchObject({ delivery_carrier: 'cargus', expected_delivery: '2023-11-15' });
  });

  it('stages LivrariOnline’s other wordings, and keeps a scan the tracker shows twice once', () => {
    expect(['Ridicat de client', 'Livrat la destinatar', 'Colet in livrare', 'Retur catre expeditor', 'Nelivrat - destinatar absent', 'Comanda anulata',
      'Depus in Pachetomat', 'Preluat din hub', 'Mesaj'].map(panduriStage))
      .toEqual(['delivered', 'delivered', 'out_for_delivery', 'returned', 'failed_attempt', 'exception', 'ready_for_pickup', 'in_transit', undefined]);
    const twice = page(row('Livrat la destinatar', 'joi, 08 ianuarie 2026 </small><small>10:33') + row('Livrat la destinatar ', 'joi, 08 ianuarie 2026 </small><small>10:33'));
    expect(parsePanduriPage(twice, AWB).events).toEqual([
      { local_time: '2026-01-08T10:33:00', description: 'Livrat la destinatar', location: 'Bucuresti', stage: 'delivered', stage_source: 'carrier_map' }]);
  });

  it('reads the not-found message for the AWB as not found, a page without rows as no history, and a page for another AWB as inconclusive', () => {
    expect(() => parsePanduriPage(missing, 'DL0000001LIB')).toThrow(expect.objectContaining({ kind: 'not_found' }));
    expect(() => parsePanduriPage(missing, 'DL0000002LIB')).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    expect(() => parsePanduriPage(found, 'DL8687401LIB')).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    expect(() => parsePanduriPage(page(''), AWB)).toThrow(expect.objectContaining({ name: 'NoHistoryError' }));
  });

  it('refuses a browser check and pages it cannot read', () => {
    expect(() => parsePanduriPage('<html><title>Just a moment...</title></html>', AWB)).toThrow(expect.objectContaining({ kind: 'challenge' }));
    for (const body of ['<html><body><form id="track-trace"></form></body></html>', page(row('Livrat', '08.01.2026 10:33')),
      page(row('Livrat', 'joi, 31 februarie 2026 </small><small>10:33')), page(row('Livrat', 'joi, 08 ianuarie 2026 </small><small>25:10')),
      page(row('Livrat', 'joi, 08 ianuarie 2026'), '')]) {
      expect(() => parsePanduriPage(body, AWB), body.slice(0, 80)).toThrow(expect.objectContaining({ kind: 'schema' }));
    }
  });

  it('opens the AWB’s page as the tracking form does', async () => {
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async () => new Response(found, { status: 200 }));
    const tracker = adapter(environment(fetcher));
    await expect(tracker.track({ number: ' dl868 7400 lib ' })).resolves.toMatchObject({ current_stage: 'ready_for_pickup' });
    expect(String(fetcher.mock.calls[0]![0])).toBe(`${PAGE}?awb=${AWB}`);
    expect(fetcher.mock.calls[0]![1]).toMatchObject({ redirect: 'manual' });
    await expect(tracker.recognize!(AWB)).resolves.toMatchObject({ known: true });
    const unknown = vi.fn<typeof fetch>().mockImplementation(async () => new Response(missing, { status: 200 }));
    await expect(adapter(environment(unknown)).recognize!('DL0000001LIB')).resolves.toEqual({ known: false });
  });

  it('refuses other input and reads a throttle, a browser check and another HTTP answer apart', async () => {
    const tracker = adapter(environment(vi.fn<typeof fetch>()));
    for (const number of ['DL1', 'DL8687400LIB/1', 'PACHETOMAT']) {
      await expect(tracker.track({ number }), number).rejects.toMatchObject({ kind: 'invalid_input' });
    }
    const answer = (body: string, status: number, headers?: Record<string, string>) => adapter(environment(
      vi.fn<typeof fetch>().mockImplementation(async () => new Response(body, { status, headers })))).track({ number: AWB });
    await expect(answer('', 429)).rejects.toMatchObject({ kind: 'rate_limited' });
    await expect(answer('<html><title>Just a moment...</title></html>', 403)).rejects.toMatchObject({ kind: 'challenge' });
    await expect(answer('', 302, { Location: '/Account/Login' })).rejects.toMatchObject({ kind: 'transport' });
    await expect(answer('<html>Error</html>', 503)).rejects.toMatchObject({ kind: 'transport' });
  });
});
