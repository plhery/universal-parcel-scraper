import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { sameInstantIdentityPolicy } from '../../core/catalog/eventIdentity.js';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import type { TrawlClient } from '../../core/transport/trawl.js';
import { adapter, SKYPOSTAL_API } from './adapter.js';
import { prindelPageUrl, prindelStep, readPrindel } from './prindel.js';
import statuses from './statuses.json' with { type: 'json' };

const NUMBER = 'SKAMZUS0000000003';
const page = readFileSync(new URL('./fixtures/prindel.html', import.meta.url), 'utf8');
const unknown = readFileSync(new URL('./fixtures/prindel-unknown.html', import.meta.url), 'utf8');
const firewall = '<!DOCTYPE html><html><head><title>Attention Required! | Cloudflare</title></head><body>Sorry, you have been blocked</body></html>';

describe('Prindel’s page for SkyPostal’s parcels in Colombia', () => {
  it('reads each step on Colombia’s clock, in its town, with SkyPostal’s code and wording for it', () => {
    const result = readPrindel(page, ` ${NUMBER.toLowerCase()} `);
    expect(result).toMatchObject({ status: 'delivered', current_stage: 'delivered', current_stage_source: 'carrier_map', last_status_text: 'DELIVERED',
      last_update: '2026-05-20T14:05:11-05:00', expected_delivery: null, destination_country: 'CO', history_truncated: true });
    expect(result.events?.map((event) => [event.time, event.location, event.provider_code, event.description, event.stage])).toEqual([
      ['2026-05-20T14:05:11-05:00', 'POPAYAN', 'DEL', 'DELIVERED', 'delivered'],
      ['2026-05-20T08:12:40-05:00', 'POPAYAN', 'OFD', 'OUT FOR DELIVERY', 'out_for_delivery'],
      ['2026-05-19T17:31:02-05:00', 'SOACHA (C/MARCA)', 'ICA', 'INCORRECT / INCOMPLETE ADDRESS', 'exception'],
      ['2026-05-19T06:40:09-05:00', 'POPAYAN', 'PRS', 'PACKAGE RECEIVED AT TRANSIT STATION', 'in_transit'],
      ['2026-05-18T19:02:33-05:00', 'BOGOTA', 'INT', 'IN TRANSIT', 'in_transit'],
      ['2026-05-18T11:20:05-05:00', 'BOGOTA', 'TTC', 'TENDERED TO LOCAL CARRIER', 'in_transit'],
      ['2026-05-18T07:45:00-05:00', 'BOGOTA', undefined, 'Recogida en Aduanas', 'in_transit'],
    ]);
    expect(result.events?.every((event) => event.time_zone === 'America/Bogota' && event.time_zone_basis === 'carrier')).toBe(true);
    expect(result.events?.[0]?.local_time).toBe('2026-05-20T14:05:11');
  });

  it('gives a step SkyPostal relays the wording and stage SkyPostal’s own code has', () => {
    const known = statuses.entries as { code?: string; wording: string; stage: string }[];
    for (const title of ['Ingreso a CEDI', 'Saliendo a ciudad Destino', 'En tránsito nacional', 'Ingreso Cedi Destino', 'Salida a Ruta',
      'Solicitar Cita o Programar nuevo intento', 'Cerrado', 'Dirección Errada', 'Bloqueos o imposibilidad de entrega', 'Entregado', 'Recogida en Aduanas']) {
      const step = prindelStep(title);
      expect(known.find((entry) => entry.code === step.provider_code && entry.wording === step.description), title).toMatchObject({ stage: step.stage });
    }
  });

  it('keeps a step it has not met in Prindel’s words, read by the shared rules', () => {
    expect(prindelStep('Devuelto al remitente')).toMatchObject({ description: 'Devuelto al remitente', stage: 'returned' });
    expect(prindelStep('Paso sin nombre')).toEqual({ description: 'Paso sin nombre' });
    const result = readPrindel(page.replace('>Entregado</span>\n                        <span class=\'desc\'', '>Paso sin nombre</span>\n                        <span class=\'desc\''), NUMBER);
    expect(result).toMatchObject({ current_stage: 'out_for_delivery', last_status_text: 'Paso sin nombre' });
  });

  it('keeps a number Prindel lacks, another parcel, one without a step and a changed page apart', () => {
    expect(() => readPrindel(unknown, NUMBER)).toThrow(expect.objectContaining({ kind: 'not_found' }));
    expect(() => readPrindel(page, 'SKAMZUS0000000004')).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    const bare = page.replace(/<div class='single_track'>[\s\S]*?<\/span>\s*<\/div>\s*<\/div>/g, '');
    expect(() => readPrindel(bare, NUMBER)).toThrow(expect.objectContaining({ name: 'NoHistoryError' }));
    for (const changed of ['<html><body>Mantenimiento</body></html>', page.replace('2026-05-20T14:05:11.4470000', '2026-13-45T14:05:11'),
      page.replace('2026-05-20T14:05:11.4470000', 'ayer'), page.replace(/(<span class='title'>)Entregado/, '$1')]) {
      expect(() => readPrindel(changed, NUMBER)).toThrow(expect.objectContaining({ kind: 'schema' }));
    }
  });
});

it('names one scan by its instant and code, whichever of the two sites told it', () => {
  expect(sameInstantIdentityPolicy('skypostal')).toMatchObject({ storedSources: ['skypostal'], requireProviderCode: true });
});

describe('SkyPostal lookups its firewall turns away', () => {
  const setup = (prindel: () => Response, trawl = false) => {
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async (url) => (String(url) === SKYPOSTAL_API
      ? new Response(firewall, { status: 403, headers: { 'Content-Type': 'text/html' } }) : prindel()));
    const scrape = vi.fn().mockRejectedValue(new Error('no browser here'));
    const recorder = { ...NOOP_RECORDER, step: vi.fn(), lookup: vi.fn() };
    const instance = adapter({ fetcher, recorder, env: {}, trawl: trawl ? { scrape } as unknown as TrawlClient : null, browserExecutablePath: null });
    return { instance, fetcher, scrape, recorder, asked: () => fetcher.mock.calls.map(([url]) => String(url)) };
  };
  const html = (body: string, status = 200) => () => new Response(body, { status, headers: { 'Content-Type': 'text/html; charset=UTF-8' } });

  it('answers with Prindel’s page and opens no browser, for a lookup and for recognition', async () => {
    const f = setup(html(page), true);
    await expect(f.instance.track({ number: NUMBER })).resolves.toMatchObject({ current_stage: 'delivered' });
    expect(f.asked()).toEqual([prindelPageUrl(NUMBER)]);
    expect(f.recorder.step).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ step: 'prindel', outcome: 'ok' }));
    await expect(f.instance.recognize!(NUMBER)).resolves.toMatchObject({ known: true, finished: true });
    // Without a browser service SkyPostal's own lookup is asked first.
    expect(f.asked().slice(1)).toEqual([SKYPOSTAL_API, prindelPageUrl(NUMBER)]);
    expect(f.scrape).not.toHaveBeenCalled();
  });

  it('leaves SkyPostal’s refusal as the answer for a parcel Prindel lacks or does not tell, and goes on to the page in the browser', async () => {
    for (const reply of [html(unknown), html('', 429), html(firewall, 403)]) {
      await expect(setup(reply).instance.track({ number: NUMBER })).rejects.toMatchObject({ kind: 'challenge', message: 'SkyPostal refused the lookup' });
    }
    await expect(setup(html('', 404)).instance.track({ number: NUMBER })).rejects.toMatchObject({ kind: 'transport' });
    await expect(setup(html('<html></html>')).instance.track({ number: NUMBER })).rejects.toMatchObject({ kind: 'schema' });
    for (const reply of [html(unknown), html('', 404), html('<html></html>')]) {
      const f = setup(reply, true);
      await expect(f.instance.track({ number: NUMBER })).rejects.toThrow('no browser here');
      expect(f.scrape).toHaveBeenCalledOnce();
    }
  });

  it('does not ask Prindel about the layouts of parcels to Brazil', async () => {
    const f = setup(html(page));
    await expect(f.instance.track({ number: 'SP000000000017BR' })).rejects.toMatchObject({ kind: 'challenge' });
    expect(f.asked()).toEqual([SKYPOSTAL_API]);
  });
});
