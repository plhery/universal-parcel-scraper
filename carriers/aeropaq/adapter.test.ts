import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { parseIplus } from '../domex-do/iplus.js';
import { adapter, TENANT } from './adapter.js';

const fixture = (name: string) => readFileSync(new URL(`./fixtures/${name}.html`, import.meta.url), 'utf8');
const found = fixture('found');
const missing = fixture('not-found');
const NUMBER = 'WR02-012345678';
const UNKNOWN = 'AP0000000001';
const environment = (fetcher: typeof fetch) => ({ fetcher, userAgent: 'Test Agent', recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });
const answering = (body: string, status = 200) => vi.fn<typeof fetch>().mockImplementation(async () => new Response(body, { status }));

describe('Aeropaq on its iPlus status page', () => {
  it('stages the wordings its own tracking script shows, and leaves billing and payment without a stage', () => {
    const result = parseIplus(TENANT, found, NUMBER);
    expect(result.events!.map(({ local_time, description, location, stage }) => [local_time, description, location, stage])).toEqual([
      ['2026-03-14T10:32:05', 'Entregado', 'Santo Domingo', 'delivered'],
      ['2026-03-14T10:31:50', 'Facturado', 'Santo Domingo', undefined],
      ['2026-03-14T10:31:48', 'Pago Confirmado', undefined, undefined],
      ['2026-03-13T16:15:40', 'Disponible', 'Santo Domingo', 'ready_for_pickup'],
      ['2026-03-13T09:05:12', 'En Distribución', 'Santo Domingo', 'in_transit'],
      ['2026-03-12T15:20:00', 'Liberado de Aduanas', 'Santo Domingo', 'in_transit'],
      ['2026-03-11T14:46:31', 'Tránsito', 'Miami', 'in_transit'],
      ['2026-03-11T13:10:09', 'Embarcado', 'Miami', 'in_transit'],
      ['2026-03-10T18:40:22', 'Empacado', 'Miami', 'in_transit'],
      ['2026-03-10T11:42:03', 'Recibido Miami', 'Miami', 'accepted'],
    ]);
    expect(result).toMatchObject({ status: 'delivered', current_stage: 'delivered', current_stage_source: 'carrier_map', last_status_text: 'Entregado' });
    // Billing and payment after the parcel reached the counter keep it there.
    const waiting = parseIplus(TENANT, found.replace(/<\/tr><tr id="cphCuerpo_gvEstatus_DXDataRow0"[\s\S]*?(?=<\/tr><tr id="cphCuerpo_gvEstatus_DXDataRow1")/, ''), NUMBER);
    expect(waiting).toMatchObject({ current_stage: 'ready_for_pickup', last_status_text: 'Facturado' });
  });

  it('reads the notice for an unknown number as not found, and opens its own tenant\'s page', async () => {
    expect(() => parseIplus(TENANT, missing, UNKNOWN)).toThrowError(expect.objectContaining({ kind: 'not_found' }));
    expect(() => parseIplus(TENANT, found, 'WR02-012345679')).toThrowError(expect.objectContaining({ kind: 'indeterminate' }));
    const fetcher = answering(found);
    await expect(adapter(environment(fetcher)).track({ number: 'wr02-012345678' })).resolves.toMatchObject({ current_stage: 'delivered' });
    expect(fetcher).toHaveBeenCalledExactlyOnceWith(`https://aeropaq-online.iplus.com.do/lg-es/ut/Estatus.aspx?id=${NUMBER}`, expect.objectContaining({
      signal: expect.any(AbortSignal), redirect: 'manual', headers: expect.objectContaining({ 'User-Agent': 'Test Agent' }),
    }));
  });
});
