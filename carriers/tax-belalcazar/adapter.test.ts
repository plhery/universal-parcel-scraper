import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { parseFivePostal } from '../certipostal/fivepostal.js';
import { viewerText } from '../../testing/viewerText.js';
import { adapter, TENANT } from './adapter.js';

const read = (path: string) => readFileSync(new URL(path, import.meta.url), 'utf8');
const guide = '900000000003';
const unknown = '999999999999990';
// No guide of Tax Belalcázar is public: Pronto Envíos's delivered guide up to its delivery, as this tenant's API would return it.
const pronto = JSON.parse(read('../pronto-envios/fixtures/delivered.json')) as { data_track: Record<string, unknown>[] };
const found = JSON.stringify({
  success: true, data: { tagid: Number(guide) },
  data_track: pronto.data_track.filter((row) => row.type_state_name !== 'Certificacion').map((row) => ({ ...row, tagid: Number(guide) })),
});
const missing = read('./fixtures/missing.json');

describe('Tax Belalcázar guest guide tracking', () => {
  it('reads a guide’s movements with the platform’s stages only', () => {
    const result = parseFivePostal(found, guide, 200, TENANT);
    expect(result).toMatchObject({
      status: 'delivered', current_stage: 'delivered', last_status_text: 'ENTREGA SIN IMAGEN', last_update_local: '2025-05-22T17:38:11',
    });
    // The repeated check-in collapses; the guide scan after the delivery is left out.
    expect(result.events).toHaveLength(7);
    expect(result.events?.[0]).toMatchObject({ location: 'VALLEDUPAR', stage: 'delivered' });
    expect(result.events?.at(-1)).toEqual({ local_time: '2025-05-15T16:38:32', description: 'INGRESADA EN POS', location: 'PASTO' });
  });

  it('gives the parties, the delivery address with its town and the weight', () => {
    const response = JSON.parse(found);
    Object.assign(response.data, { reseiver_name: 'ANA EJEMPLO', reseiver_address: 'CALLE EJEMPLO # 0 - 00', destiny_name: 'PUEBLO EJEMPLO', sender_name: 'FIRMA EJEMPLO', weight: 10 });
    const result = parseFivePostal(JSON.stringify(response), guide, 200, TENANT);
    expect(result).toMatchObject({
      receiver_name: 'ANA EJEMPLO', receiver_address: 'CALLE EJEMPLO # 0 - 00\nPUEBLO EJEMPLO', sender_name: 'FIRMA EJEMPLO', weight_kg: 10,
    });
    expect(viewerText(result)).not.toMatch(/ANA EJEMPLO|CALLE EJEMPLO/);
  });

  it('reads the older API’s sentence as not found only for the asked guide', () => {
    expect(() => parseFivePostal(missing, unknown, 404, TENANT)).toThrow(expect.objectContaining({ kind: 'not_found' }));
    expect(() => parseFivePostal(missing, '999999999999991', 404, TENANT)).toThrow(expect.objectContaining({ kind: 'schema' }));
    expect(() => parseFivePostal(found, '900000000004', 200, TENANT)).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
  });

  it('asks the tenant’s API for the whole guide with the caller’s user agent and signal', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(new Response(missing, { status: 404 }));
    const tracker = adapter({
      fetcher, userAgent: 'FivePostal Test', trawl: null, browserExecutablePath: null, env: {}, recorder: NOOP_RECORDER,
    });
    await expect(tracker.track({ number: unknown }, { budgetMs: 2_000 })).rejects.toMatchObject({ kind: 'not_found' });
    expect(fetcher).toHaveBeenCalledExactlyOnceWith(
      `https://tbl.api.fivesoft.com.co/fivepostal/api/v1.0/public/tag/v3/${unknown}`,
      expect.objectContaining({
        signal: expect.any(AbortSignal),
        headers: expect.objectContaining({ 'User-Agent': 'FivePostal Test', Origin: 'https://belalcazar.fivesoft.com.co' }),
      }),
    );
    await expect(tracker.track({ number: 'TB 123' })).rejects.toMatchObject({ kind: 'invalid_input' });
    expect(fetcher).toHaveBeenCalledOnce();
  });
});
