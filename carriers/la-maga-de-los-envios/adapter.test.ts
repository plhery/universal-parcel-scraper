import { describe, expect, it, vi } from 'vitest';
import { carrierIdFromName } from '../../core/catalog/hints.js';
import { detectCarrierMatch } from '../../core/detection/index.js';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import found from '../smart-cargo-express/fixtures/found.json' with { type: 'json' };
import { adapter } from './adapter.js';

// An invented reference, given as the seal of the platform's public record.
const NUMBER = 'QZXHG7K2W9';
const environment = (fetcher: typeof fetch) => ({ fetcher, recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });
const answering = (response: Response) => adapter(environment(vi.fn<typeof fetch>().mockResolvedValueOnce(response)));

describe('La Maga de los Envíos', () => {
  it('takes the firm\'s names and claims no shape', () => {
    for (const name of ['La Maga de los Envíos', 'MV Solutions USA']) expect(carrierIdFromName(name), name).toBe('la-maga-de-los-envios');
    expect(detectCarrierMatch(NUMBER).candidates ?? []).not.toContain('la-maga-de-los-envios');
  });

  it('asks its own host for the whole reference and keeps the record\'s states', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValueOnce(Response.json({ ...found, Sello: NUMBER }));
    const result = await adapter(environment(fetcher)).track({ number: ` ${NUMBER.toLowerCase()} ` });
    expect(result).toMatchObject({ status: 'in_transit', last_status_text: 'CONSOLIDADO', last_update_local: '2025-04-22T19:23:13' });
    expect(result.events).toHaveLength(2);
    const asked = new URL(String(fetcher.mock.calls[0]![0]));
    expect(asked.origin + asked.pathname).toBe('https://lamagadelosenvios.helgasys.com/consulta-estado/consultarEstadoTransportadorWSDOS');
    expect(JSON.parse(asked.searchParams.get('datos')!)).toMatchObject({ campo: NUMBER });
  });

  it('reads the platform\'s sentence for the reference as not found, and a record of another as indeterminate', async () => {
    await expect(answering(new Response(`No se encontró la referencia ${NUMBER}.`, { status: 404 })).track({ number: NUMBER }))
      .rejects.toMatchObject({ kind: 'not_found' });
    await expect(answering(Response.json({ ...found, Sello: 'QZXHG7K2W8' })).track({ number: NUMBER })).rejects.toMatchObject({ kind: 'indeterminate' });
  });

  it('sends nothing for a reference the tracker cannot be asked for', async () => {
    const fetcher = vi.fn<typeof fetch>();
    for (const number of ['AB1', 'A1/B2', 'A'.repeat(41)]) {
      await expect(adapter(environment(fetcher)).track({ number }), number).rejects.toMatchObject({ kind: 'invalid_input' });
    }
    expect(fetcher).not.toHaveBeenCalled();
  });
});
