import { readFileSync } from 'node:fs';
import { load } from 'cheerio';
import { describe, expect, it, vi } from 'vitest';
import { statusMapAnswer } from '../../core/catalog/statusMaps.js';
import { InvalidInputError, UpstreamNetworkError } from '../../core/errors/index.js';
import { normalizeCarrierResult } from '../../core/result/index.js';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { viewerText } from '../../testing/viewerText.js';
import { adapter, ODM_TRACKING, OdmTracker, odmTrackingUrl } from './adapter.js';
import { normalizeOdmGuide, odmWording, parseOdm } from './parser.js';
import { odmStage } from './status.js';
import numbers from './numbers.json' with { type: 'json' };
import statuses from './statuses.json' with { type: 'json' };

// The public sample, whose page the delivered fixture keeps.
const DELIVERED = numbers.records[0]!.number;
const PADDED = DELIVERED.replace(/^([A-Z])(\d+)$/, (_, letter: string, serial: string) => `${letter}${serial.padStart(9, '0')}`);
const UNKNOWN = 'P999999999';
const READ_AT = Date.parse('2026-12-22T07:00:00Z');
const ROWS = 'ol.odm-track-events > li';
const html = (name: string) => readFileSync(new URL(`./fixtures/${name}.html`, import.meta.url), 'utf8');
const delivered = html('delivered');
const absent = html('not-found');
const edit = (change: (document: ReturnType<typeof load>) => void, body = delivered) => {
  const $ = load(body);
  change($);
  return $.html();
};
const reply = (body = delivered, code = 200, headers: Record<string, string> = {}) =>
  new Response(body, { status: code, headers: { 'Content-Type': 'text/html; charset=UTF-8', ...headers } });
const carrier = (fetcher: typeof fetch) => adapter({ fetcher, recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });

describe('ODM Express tracking adapter', () => {
  it('reads a delivered guide\'s rows, newest first, on the branches\' wall clocks', () => {
    const result = normalizeCarrierResult(parseOdm(delivered, DELIVERED, READ_AT));
    expect(result).toMatchObject({ status: 'delivered', current_stage: 'delivered', current_stage_source: 'carrier_map',
      last_status_text: 'ENTREGADO, ACUSE SCANNEADO', last_update: null, expected_delivery: null });
    expect(result.events!.map((event) => [event.local_time, event.description, event.location ?? null, event.stage])).toEqual([
      ['2025-05-07T14:37:00', 'ENTREGADO, ACUSE SCANNEADO', null, 'delivered'],
      ['2025-05-07T14:37:00', 'CP ENTREGADA', null, 'delivered'],
      ['2025-05-03T09:34:00', 'EN RUTA DE REPARTO', null, 'out_for_delivery'],
      ['2025-05-03T09:17:00', 'RECIBIDA EN : CEDIS LEON, GTO, ORIGEN : CEDIS VALLEJO', 'CEDIS LEON, GTO', 'in_transit'],
      ['2025-05-02T23:03:00', 'TRASL. A : HILARIO MEDINA, GTO, unidad: 71 OMNICARGA', null, 'in_transit'],
      ['2025-05-02T09:16:00', 'RECIBIDA EN : CEDIS VALLEJO, ORIGEN : CEDIS CHIHUAHUA CHI', 'CEDIS VALLEJO', 'in_transit'],
      ['2025-04-30T07:33:00', 'TRASL. A : CEDIS VALLEJO, unidad: R1248 OMNICARGA', null, 'in_transit'],
      ['2025-04-29T12:33:00', 'TRASL. A : CHIHUAHUA, unidad: 1255 OMNIBUS', null, 'in_transit'],
      ['2025-04-29T11:48:00', 'C.P. DOCUMENTADA', null, 'accepted'],
    ]);
    expect(result.events!.every((event) => event.time === undefined)).toBe(true);
    expect(result).toMatchObject({ signed_by: 'SAMPLE RECEIVER', courier_name: 'SAMPLE COURIER' });
    expect(viewerText(result)).not.toMatch(/SAMPLE/);
    // The employee who documented the guide, the route references and the receipt stay out.
    expect(JSON.stringify(result)).not.toMatch(/USUARIO|RECIBIO|Guia|acuses|firma/i);
  });

  it('cuts the route references and the people out of an observation', () => {
    expect(odmWording('[Guia: 1307567] :  EN RUTA DE REPARTO, MENSAJERO : ANA PEREZ')).toBe('EN RUTA DE REPARTO');
    expect(odmWording('CP ENTREGADA, 07/05/2025 RECIBIO: ANA PEREZ')).toBe('CP ENTREGADA');
    expect(odmWording('C.P. DOCUMENTADA POR USUARIO :ALGUIEN')).toBe('C.P. DOCUMENTADA');
    expect(odmWording('RECIBIDA EN : CEDIS VALLEJO, [Guia Paq.: 18427] ORIGEN : CEDIS CHIHUAHUA CHI'))
      .toBe('RECIBIDA EN : CEDIS VALLEJO, ORIGEN : CEDIS CHIHUAHUA CHI');
  });

  it('takes the year from the delivery row that writes its day in full, else from the read', () => {
    const dates = (body: string, at = READ_AT) => parseOdm(body, DELIVERED, at).events!.map((event) => event.local_time!.slice(0, 10));
    const plain = edit(($) => { $(ROWS).eq(1).children('small').text('CP ENTREGADA'); });
    expect(dates(plain).at(0)).toBe('2026-05-07');
    expect(dates(plain, Date.parse('2026-05-06T20:00:00Z')).at(0)).toBe('2026-05-07');
    expect(dates(plain, Date.parse('2026-05-05T20:00:00Z')).at(0)).toBe('2025-05-07');
    // The receipt's scan and the rows before the delivery stay on their side of it across New Year.
    const turn = edit(($) => {
      const clock = (index: number, text: string) => $(ROWS).eq(index).children('p').text(text);
      clock(0, '20 feb · 12:05 a. m.');
      clock(1, '2 ene · 12:30 p. m.');
      $(ROWS).eq(1).children('small').text('CP ENTREGADA, 02/01/2025 RECIBIO: SAMPLE');
      clock(2, '31 dic · 9:34 a. m.');
      $(ROWS).slice(3).remove();
    });
    expect(parseOdm(turn, DELIVERED, READ_AT).events!.map((event) => event.local_time))
      .toEqual(['2025-02-20T00:05:00', '2025-01-02T12:30:00', '2024-12-31T09:34:00']);
  });

  it('asks the page for the guide padded to nine digits, however it was typed', async () => {
    const fetcher = vi.fn<typeof fetch>(async () => reply());
    await expect(carrier(fetcher).track({ number: ` ${DELIVERED.toLowerCase()} ` })).resolves.toMatchObject({ status: 'delivered' });
    await expect(carrier(fetcher).track({ number: PADDED })).resolves.toMatchObject({ status: 'delivered' });
    expect(new Set(fetcher.mock.calls.map(([url]) => String(url)))).toEqual(new Set([`${ODM_TRACKING}?rastreo_fall=${PADDED}`]));
    expect(odmTrackingUrl(DELIVERED)).toBe(`https://odmexpress.com.mx/rastreo/?rastreo_fall=${PADDED}`);
  });

  it('keeps an observation neither map knows without a stage', () => {
    const unknown = edit(($) => { $(ROWS).slice(1).remove(); $(ROWS).children('small').text('CAMBIO DE PLAZA'); });
    const result = parseOdm(unknown, DELIVERED, READ_AT);
    expect(result).toMatchObject({ status: 'unknown', last_status_text: 'CAMBIO DE PLAZA', last_update_local: '2026-05-07T14:37:00' });
    expect(result).not.toHaveProperty('current_stage');
    expect(result.events![0]).not.toHaveProperty('stage');
  });

  it('answers not found only when the notice names the guide asked', async () => {
    expect(() => parseOdm(absent, UNKNOWN)).toThrow(expect.objectContaining({ kind: 'not_found' }));
    expect(() => parseOdm(absent, 'P999999998')).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    const refused = edit(($) => { $('#odm-guia-error').text('La guía está incompleta. Faltan 2 números.'); }, absent);
    expect(() => parseOdm(refused, UNKNOWN)).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    await expect(carrier(vi.fn<typeof fetch>(async () => reply(absent))).track({ number: UNKNOWN }))
      .rejects.toMatchObject({ kind: 'not_found' });
  });

  it('rejects a card for another guide, or several, as inconclusive', () => {
    const other = edit(($) => { $('.odm-track-status strong').text('GUÍA P000325591'); });
    expect(() => parseOdm(other, DELIVERED)).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    const two = edit(($) => { $('article').after($('article').clone()); });
    expect(() => parseOdm(two, DELIVERED)).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
  });

  it('fails on a page without its history, or a row without its day and clock, instead of guessing', () => {
    expect(() => parseOdm('<html><body><p>Mantenimiento</p></body></html>', DELIVERED)).toThrow(expect.objectContaining({ kind: 'schema' }));
    expect(() => parseOdm(edit(($) => { $(ROWS).remove(); }), DELIVERED)).toThrow(expect.objectContaining({ kind: 'schema' }));
    for (const clock of ['30 feb · 2:37 p. m.', '7 foo · 2:37 p. m.', '7 may · 14:37 p. m.', '7 may', '']) {
      const bad = edit(($) => { $(ROWS).eq(3).children('p').text(clock); });
      expect(() => parseOdm(bad, DELIVERED), clock).toThrow(expect.objectContaining({ kind: 'schema' }));
    }
  });

  it('keeps a browser check or a refusal apart from a missing guide', async () => {
    const check = '<html><head><title>Just a moment...</title></head><body>_cf_chl_opt</body></html>';
    expect(() => parseOdm(check, DELIVERED)).toThrow(expect.objectContaining({ kind: 'challenge' }));
    await expect(carrier(vi.fn<typeof fetch>(async () => reply(check, 403, { 'cf-mitigated': 'challenge' }))).track({ number: DELIVERED }))
      .rejects.toMatchObject({ kind: 'challenge' });
    await expect(new OdmTracker({ fetcher: vi.fn<typeof fetch>(async () => reply('denied', 403)) }).fetch(DELIVERED))
      .rejects.toMatchObject({ kind: 'transport' });
    await expect(new OdmTracker({ fetcher: vi.fn<typeof fetch>(async () => reply('', 301, { Location: '/' })) }).fetch(DELIVERED))
      .rejects.toMatchObject({ kind: 'transport' });
  });

  it('tries once more after a network failure', async () => {
    const fetcher = vi.fn<typeof fetch>()
      .mockRejectedValueOnce(new UpstreamNetworkError('ODM Express', 'socket hang up'))
      .mockResolvedValueOnce(reply());
    await expect(new OdmTracker({ fetcher }).fetch(DELIVERED)).resolves.toMatchObject({ status: 'delivered' });
    expect(fetcher).toHaveBeenCalledTimes(2);
  });

  it('rejects anything but a letter and five to nine digits without a request', async () => {
    const fetcher = vi.fn<typeof fetch>();
    for (const typed of ['325590', 'PP325590', 'P1234', 'P1234567890', `${DELIVERED},P1234567`, '']) {
      expect(() => normalizeOdmGuide(typed)).toThrow(InvalidInputError);
      await expect(carrier(fetcher).track({ number: typed })).rejects.toMatchObject({ kind: 'invalid_input' });
    }
    expect(fetcher).not.toHaveBeenCalled();
  });

  it('maps every recorded wording to its stage', () => {
    for (const entry of statuses.entries) {
      expect(odmStage(entry.wording)?.stage, entry.wording).toBe(entry.stage);
      expect(statusMapAnswer({ carrier: 'odm-express', providerCode: null, description: entry.wording }), entry.wording)
        .toEqual({ kind: 'mapped', stage: entry.stage });
    }
    expect(statusMapAnswer({ carrier: 'odm-express', providerCode: 'X', description: 'CP ENTREGADA' })).toEqual({ kind: 'unknown' });
    expect(odmStage('CAMBIO DE PLAZA')).toBeNull();
  });
});
