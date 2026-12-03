import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { parseIplus } from '../domex-do/iplus.js';
import { adapter, TENANT } from './adapter.js';

const fixture = (name: string) => readFileSync(new URL(`./fixtures/${name}.html`, import.meta.url), 'utf8');
const found = fixture('found');
const missing = fixture('not-found');
const NUMBER = 'TQ0123456789';
const UNKNOWN = 'TQ0000000001';
const environment = (fetcher: typeof fetch) => ({ fetcher, userAgent: 'Test Agent', recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });
const answering = (body: string, status = 200) => vi.fn<typeof fetch>().mockImplementation(async () => new Response(body, { status }));

describe('Tupaq Courier on its iPlus status page', () => {
  it('reads the dated scans at their wall clocks, staged by the milestones and the shared wording rules', () => {
    const result = parseIplus(TENANT, found, NUMBER);
    expect(result.events!.map(({ local_time, description, location, stage, stage_source }) => [local_time, description, location, stage, stage_source])).toEqual([
      ['2026-03-14T10:32:00', 'Entregado', 'Santo Domingo', 'delivered', 'carrier_map'],
      ['2026-03-13T16:15:00', 'Disponible', 'Santo Domingo', 'ready_for_pickup', 'carrier_map'],
      ['2026-03-12T09:20:00', 'Aduana', 'Santo Domingo', 'customs', 'wording:language'],
      ['2026-03-11T14:46:00', 'Tránsito', 'Miami', 'in_transit', 'carrier_map'],
      ['2026-03-10T11:42:00', 'Recibido', undefined, undefined, undefined],
    ]);
    expect(result).toMatchObject({ status: 'delivered', current_stage: 'delivered', last_status_text: 'Entregado', last_update: null });
    expect(result.events!.some(event => event.time)).toBe(false);
  });

  it('reads the notice for an unknown number as not found, and a page for another number as inconclusive', () => {
    expect(() => parseIplus(TENANT, missing, UNKNOWN)).toThrowError(expect.objectContaining({ kind: 'not_found' }));
    expect(() => parseIplus(TENANT, missing, NUMBER)).toThrowError(expect.objectContaining({ kind: 'schema' }));
    expect(() => parseIplus(TENANT, found, 'TQ0123456780')).toThrowError(expect.objectContaining({ kind: 'indeterminate' }));
  });

  it('opens the page under the Tupaq path of the shared iPlus host', async () => {
    const fetcher = answering(missing);
    await expect(adapter(environment(fetcher)).track({ number: 'tq0000000001' })).rejects.toMatchObject({ kind: 'not_found' });
    expect(fetcher).toHaveBeenCalledExactlyOnceWith(`https://app.iplus.com.do/tupaq/fe/lg-es/ut/Estatus.aspx?id=${UNKNOWN}`, expect.objectContaining({
      signal: expect.any(AbortSignal), redirect: 'manual', headers: expect.objectContaining({ 'User-Agent': 'Test Agent' }),
    }));
    await expect(adapter(environment(answering('', 404))).track({ number: NUMBER })).rejects.toMatchObject({ kind: 'transport' });
  });
});
