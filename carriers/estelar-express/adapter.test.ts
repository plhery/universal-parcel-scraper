import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { normalizeStatusWording } from '../../core/status/statusMap.js';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { parseGelotra } from '../redecarga/gelotra.js';
import { REDECARGA } from '../redecarga/parser.js';
import { adapter, TENANT } from './adapter.js';
import { statusMap } from './status.js';
import statuses from './statuses.json' with { type: 'json' };

const read = (path: string) => readFileSync(new URL(path, import.meta.url), 'utf8');
const first = read('./fixtures/EE2469625.html');
const second = read('./fixtures/EE2486734.html');
const third = read('./fixtures/REM709375.html');
const missing = read('./fixtures/missing.html');
const unknown = 'ZZZZZZZZ000000000000000';

describe('Estelar Express guest guide tracking', () => {
  it('reads a delivered guide with the office and logistics centres as locations', () => {
    const answer = parseGelotra(first, 'EE2469625', TENANT);
    expect(answer).toMatchObject({
      status: 'delivered', current_stage: 'delivered', current_stage_source: 'explicit_mapping',
      last_status_text: 'Encomienda cumplida', last_update: null, last_update_local: '2025-08-23T09:55:40', expected_delivery: null,
    });
    expect(answer.events?.map((event) => [event.local_time, event.description, event.location, event.stage])).toEqual([
      ['2025-08-23T09:55:40', 'Encomienda cumplida', undefined, 'delivered'],
      ['2025-08-23T09:55', 'Recibido en destino', undefined, 'delivered'],
      ['2025-08-19T11:04:44', 'Mercancia en reparto urbano', undefined, 'out_for_delivery'],
      ['2025-08-19T05:26:54', 'Mercancía en muellex', 'C.L. TUNJA', 'in_transit'],
      ['2025-08-16T15:34:36', 'Mercancía en tránsito nacional', undefined, 'in_transit'],
      ['2025-08-16T15:23:53', 'Mercancía en muellex', 'C.L. BOGOTÁ', 'in_transit'],
      ['2025-08-16T11:04:00', 'Mercancía despachada desde oficina', undefined, 'in_transit'],
      ['2025-08-16T11:03:59', 'Mercancía aforada', 'Oficina BTA - CARVAJAL', 'accepted'],
    ]);
    // The leg's destination after a departure is not where the guide is.
    expect(answer.events?.[4]?.original_description).toBe('Mercancía en tránsito nacional - Destino C.L. DUITAMA');
    expect(answer.events?.[7]?.original_description).toBe('Mercancía aforada - Oficina BTA - CARVAJAL');
  });

  it('lists scans that share a clock newest first, as the page lists them oldest first', () => {
    const answer = parseGelotra(second, 'EE2486734', TENANT);
    expect(answer.events).toHaveLength(10);
    expect(answer.events?.slice(-2).map((event) => [event.local_time, event.description, event.location])).toEqual([
      ['2025-08-26T12:57:11', 'Mercancía despachada desde oficina', undefined],
      ['2025-08-26T12:57:11', 'Mercancía aforada', 'Oficina MED - SUR 1'],
    ]);
  });

  it('stages a dock with no centre named, between a departure and the next centre’s dock', () => {
    const answer = parseGelotra(third, 'REM709375', TENANT);
    expect(answer).toMatchObject({ status: 'delivered', last_status_text: 'Encomienda cumplida', last_update_local: '2025-08-23T10:48:35' });
    expect(answer.events?.slice(4, 8).map((event) => [event.local_time, event.description, event.location, event.stage])).toEqual([
      ['2025-08-20T13:21:54', 'Mercancía en muellex', 'C.L. CALI', 'in_transit'],
      ['2025-08-19T22:13:07', 'Mercancía en muelle', undefined, 'in_transit'],
      ['2025-08-19T22:12:37', 'Mercancía en tránsito nacional', undefined, 'in_transit'],
      ['2025-08-19T21:39:42', 'Mercancía en tránsito nacional', undefined, 'in_transit'],
    ]);
    expect(answer.events?.at(-1)).toMatchObject({ location: 'Oficina MED - SUR 2', stage: 'accepted' });
  });

  it('requires the asked guide in the form and every document link', () => {
    expect(() => parseGelotra(first, 'EE2486734', TENANT)).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    expect(() => parseGelotra(first.replace('data-rastreo-guia="EE2469625"', 'data-rastreo-guia="EE2486734"'), 'EE2469625', TENANT))
      .toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    expect(() => parseGelotra(first.replace('descargar-factura?guia=EE2469625', 'descargar-factura?guia=EE2486734'), 'EE2469625', TENANT))
      .toThrow(expect.objectContaining({ kind: 'indeterminate' }));
  });

  it('reads the platform’s sentence as not found only on its own page', () => {
    expect(() => parseGelotra(missing, unknown, TENANT)).toThrow(expect.objectContaining({ kind: 'not_found' }));
    expect(() => parseGelotra(read('../redecarga/fixtures/missing.html'), unknown, TENANT))
      .toThrow(expect.objectContaining({ kind: 'schema' }));
    expect(() => parseGelotra(missing, unknown, REDECARGA)).toThrow(expect.objectContaining({ kind: 'schema' }));
  });

  it('stages every wording its statuses.json records', () => {
    for (const { wording, stage } of statuses.entries) {
      expect(statusMap.stage(null, normalizeStatusWording(wording)), wording).toBe(stage);
    }
  });

  it('asks its own host for the whole guide with the caller’s user agent and signal', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(new Response(first));
    const tracker = adapter({
      fetcher, userAgent: 'Estelar Test', trawl: null, browserExecutablePath: null, env: {}, recorder: NOOP_RECORDER,
    });
    await expect(tracker.track({ number: 'ee2469625' }, { budgetMs: 2_000 })).resolves.toMatchObject({ status: 'delivered' });
    expect(fetcher).toHaveBeenCalledExactlyOnceWith(
      new URL('https://estelarexpress.gelotra.com/rastrearguia?guia=EE2469625'),
      expect.objectContaining({ signal: expect.any(AbortSignal), headers: expect.objectContaining({ 'User-Agent': 'Estelar Test' }) }),
    );
  });
});
