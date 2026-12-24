import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { viewerText } from '../../testing/viewerText.js';
import { ENVIOPACK_MX, enviopackRefusal, parseEnviopackReply } from '../enviopack-ar/parser.js';
import { adapter } from './adapter.js';

const fixture = (name: string) => readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8');
const found = fixture('found.json');
const missing = fixture('not-found.json');
const shipment = JSON.parse(found)[0];
const withShipment = (fields: Record<string, unknown>) => JSON.stringify([{ ...shipment, ...fields }]);
const environment = (fetcher: typeof fetch) => ({ fetcher, recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });
// The day after the fixture's scans, in Mexico City.
const NOW = Date.parse('2026-02-05T18:00:00Z');
const parse = (body: string, number = 'TEST0000000002') => parseEnviopackReply(body, number, ENVIOPACK_MX, NOW);

describe('Envíopack México', () => {
  it('reads the scans newest first at their wall clocks, staged by Envíopack\'s wordings and the shared rules', () => {
    const result = parse(found);
    expect(result.events!.map(({ local_time, description, stage }) => [local_time, description, stage])).toEqual([
      ['2026-02-04T16:45:00', 'En ruta de entrega', 'out_for_delivery'],
      ['2026-02-03T09:30:00', 'El correo ya tiene tu paquete', 'accepted'],
      ['2026-02-02T11:00:00', 'El envío está listo para ser despachado', 'registered'],
    ]);
    expect(result).toEqual(expect.objectContaining({ status: 'out_for_delivery', current_stage: 'out_for_delivery', last_update: null,
      last_update_local: '2026-02-04T16:45:00', destination_country: 'MX' }));
    expect(result).not.toHaveProperty('delivery_carrier');
    expect(result.receiver_address).toBe('Ciudad Ejemplo, Jalisco');
    expect(viewerText(result)).not.toMatch(/Ejemplo|Jalisco/);
    expect(JSON.stringify(result)).not.toMatch(/800-000/);
  });

  it('names a courier by its Mexican network when the number is one of its own', () => {
    const number = 'JMX000000000001';
    const atJt = withShipment({ tracking_number: number, correo: { id: 'jt', nombre: 'J&T Express', telefono: null } });
    expect(parse(atJt, number)).toMatchObject({ delivery_carrier: 'j-and-t-mx' });
  });

  it('reads the not-found reply as not found and another number as inconclusive', () => {
    expect(enviopackRefusal(404, missing, ENVIOPACK_MX)).toMatchObject({ kind: 'not_found' });
    expect(() => parse(found, 'TEST0000000001')).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
  });

  it('asks the Mexican API for the number in its address, as the tracking page does', async () => {
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async () => new Response(missing, { status: 404 }));
    const tracker = adapter(environment(fetcher));
    expect(tracker.id).toBe('enviopack-mx');
    await expect(tracker.track({ number: 'EPZZ00000001' })).rejects.toMatchObject({ kind: 'not_found', provider: 'Envíopack México' });
    const [url, init] = fetcher.mock.calls[0]!;
    expect(String(url)).toBe('https://api-mx.enviopack.com/tracking/EPZZ00000001');
    expect(init).toMatchObject({ headers: { Origin: 'https://tracking.enviopack.com.mx', Referer: 'https://tracking.enviopack.com.mx/' } });
    const answered = vi.fn<typeof fetch>().mockImplementation(async () => new Response(found, { status: 200 }));
    await expect(adapter(environment(answered)).recognize!('TEST0000000002')).resolves.toMatchObject({ known: true });
    await expect(tracker.track({ number: 'MX1' })).rejects.toMatchObject({ kind: 'invalid_input' });
  });
});
