import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { parseIplus } from '../domex-do/iplus.js';
import { adapter, TENANT } from './adapter.js';

const fixture = (name: string) => readFileSync(new URL(`./fixtures/${name}.html`, import.meta.url), 'utf8');
const found = fixture('found');
const missing = fixture('not-found');
const NUMBER = 'CP0123456789';
const UNKNOWN = 'CP0000000001';
const environment = (fetcher: typeof fetch) => ({ fetcher, userAgent: 'Test Agent', recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });
const answering = (body: string, status = 200) => vi.fn<typeof fetch>().mockImplementation(async () => new Response(body, { status }));

describe('Caribe Pack on its iPlus status page', () => {
  it('reads the dated scans newest first at their wall clocks, with places, staged by the progress bar milestones', () => {
    const result = parseIplus(TENANT, found, NUMBER);
    expect(result.events!.map(({ local_time, description, location, stage, stage_source }) => [local_time, description, location, stage, stage_source])).toEqual([
      ['2026-03-14T10:32:05', 'Entregado', 'Puerto Plata', 'delivered', 'carrier_map'],
      ['2026-03-13T16:15:40', 'Disponible', 'Puerto Plata', 'ready_for_pickup', 'carrier_map'],
      ['2026-03-13T07:02:11', 'Tránsito', 'Santo Domingo', 'in_transit', 'carrier_map'],
      ['2026-03-12T17:48:30', 'Recibido', undefined, undefined, undefined],
    ]);
    expect(result).toMatchObject({ status: 'delivered', current_stage: 'delivered', current_stage_source: 'carrier_map',
      last_status_text: 'Entregado', last_update: null, expected_delivery: null });
    expect(result.events!.some(event => event.time)).toBe(false);
    // A newest scan the map does not know is staged by the shared wording rules.
    const customs = parseIplus(TENANT, found.replace('400;">Entregado<', '400;">Aduana<'), NUMBER);
    expect(customs).toMatchObject({ current_stage: 'customs', current_stage_source: 'wording:language' });
    // A clock to the minute reads as well as one to the second.
    expect(parseIplus(TENANT, found.replace('10:32:05 AM', '10:32 AM'), NUMBER).events![0]!.local_time).toBe('2026-03-14T10:32:00');
  });

  it('reads the notice for an unknown number as not found, and every other page as something else', () => {
    expect(() => parseIplus(TENANT, missing, UNKNOWN)).toThrowError(expect.objectContaining({ kind: 'not_found' }));
    // The notice is bound to the number the form repeats.
    expect(() => parseIplus(TENANT, missing, NUMBER)).toThrowError(expect.objectContaining({ kind: 'schema' }));
    expect(() => parseIplus(TENANT, missing.replace('Tracking inválido', ''), UNKNOWN)).toThrowError(expect.objectContaining({ kind: 'indeterminate' }));
    // A shop's number can open the page of the number Caribe Pack received it under.
    expect(() => parseIplus(TENANT, found, 'TBA012345678901')).toThrowError(expect.objectContaining({ kind: 'indeterminate' }));
    const empty = found.replace(/<\/tr><tr id="cphCuerpo_gvEstatus_DXDataRow[\s\S]*?(?=\n\t+<\/tr>\n\t+<\/table>)/, '');
    expect(() => parseIplus(TENANT, empty, NUMBER)).toThrowError(expect.objectContaining({ name: 'NoHistoryError' }));
    expect(() => parseIplus(TENANT, found.replace('2026.03.14', '2026.02.31'), NUMBER)).toThrowError(expect.objectContaining({ kind: 'schema' }));
    expect(() => parseIplus(TENANT, '<title>Just a moment...</title>', NUMBER)).toThrowError(expect.objectContaining({ kind: 'challenge' }));
    expect(() => parseIplus(TENANT, '<form></form>', NUMBER)).toThrowError(expect.objectContaining({ kind: 'schema' }));
  });

  it('opens its own tenant\'s page for the number, with the caller\'s signal and agent', async () => {
    const fetcher = answering(found);
    await expect(adapter(environment(fetcher)).track({ number: ' cp0123456789 ' }, { budgetMs: 5000 })).resolves.toMatchObject({ current_stage: 'delivered' });
    expect(fetcher).toHaveBeenCalledExactlyOnceWith(`https://caribepack-erp.iplus.app/fe/lg-es/ut/Estatus.aspx?id=${NUMBER}`, expect.objectContaining({
      signal: expect.any(AbortSignal), redirect: 'manual', headers: expect.objectContaining({ 'User-Agent': 'Test Agent' }),
    }));
    await expect(adapter(environment(answering(found))).recognize!(NUMBER)).resolves.toMatchObject({ known: true });
    await expect(adapter(environment(answering(missing))).recognize!(UNKNOWN)).resolves.toEqual({ known: false });
  });

  it('refuses numbers the page would not repeat, and never reads an HTTP failure as not found', async () => {
    const fetcher = answering(found);
    for (const number of ['CP/0123456789', 'CP0123456789&S=1', 'ABCDEFGH', 'CP1', '-CP0123456789']) {
      await expect(adapter(environment(fetcher)).track({ number }), number).rejects.toMatchObject({ kind: 'invalid_input' });
    }
    expect(fetcher).not.toHaveBeenCalled();
    await expect(adapter(environment(answering('', 429))).track({ number: NUMBER })).rejects.toMatchObject({ kind: 'rate_limited' });
    for (const status of [302, 404]) {
      await expect(adapter(environment(answering('', status))).track({ number: NUMBER }), String(status)).rejects.toMatchObject({ kind: 'transport' });
    }
  });
});
