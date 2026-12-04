import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { parseGelotra } from '../redecarga/gelotra.js';
import { adapter, TENANT } from './adapter.js';

const read = (path: string) => readFileSync(new URL(path, import.meta.url), 'utf8');
const guide = 'GLTEST0107';
// No guide of Sumicolcarga is public: Redecarga's delivered guide as this host would show it, under this firm's logo.
const found = read('../redecarga/fixtures/31CA69835.html').replaceAll('redecarga.gelotra.com', TENANT.host)
  .replace('alt="REDECARGA S.A.S."', 'alt="EMPRESA DE TRANSPORTE SUMINISTROS COLCARGA S.A.S."').replaceAll('31CA69835', guide);
const missing = read('./fixtures/missing.html');
const unknown = 'ZZZZZZZZ000000000000000';

describe('Sumicolcarga guest guide tracking', () => {
  it('reads a guide’s timeline under the firm’s logo with the platform’s stages', () => {
    expect(parseGelotra(found, guide, TENANT)).toMatchObject({
      status: 'delivered', current_stage: 'delivered', last_status_text: 'Recibido en destino', last_update_local: '2025-06-27T11:15',
      events: [{ stage: 'delivered' }, { local_time: '2025-06-26T10:04:21', stage: 'accepted' }],
    });
  });

  it('reads the platform’s sentence as not found only on its own page for the asked guide', () => {
    expect(() => parseGelotra(missing, unknown, TENANT)).toThrow(expect.objectContaining({ kind: 'not_found' }));
    expect(() => parseGelotra(missing, 'ZZZZZZZZ000000000000001', TENANT)).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    expect(() => parseGelotra(read('../redecarga/fixtures/missing.html'), unknown, TENANT))
      .toThrow(expect.objectContaining({ kind: 'schema' }));
  });

  it('asks its own host for the whole guide with the caller’s user agent and signal', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(new Response(missing));
    const tracker = adapter({
      fetcher, userAgent: 'Gelotra Test', trawl: null, browserExecutablePath: null, env: {}, recorder: NOOP_RECORDER,
    });
    await expect(tracker.track({ number: ` ${unknown.toLowerCase()} ` }, { budgetMs: 2_000 })).rejects.toMatchObject({ kind: 'not_found' });
    expect(fetcher).toHaveBeenCalledExactlyOnceWith(
      new URL(`https://${TENANT.host}/rastrearguia?guia=${unknown}`),
      expect.objectContaining({ signal: expect.any(AbortSignal), headers: expect.objectContaining({ 'User-Agent': 'Gelotra Test' }) }),
    );
    await expect(tracker.track({ number: 'C2A-12345' })).rejects.toMatchObject({ kind: 'invalid_input' });
    expect(fetcher).toHaveBeenCalledOnce();
  });
});
