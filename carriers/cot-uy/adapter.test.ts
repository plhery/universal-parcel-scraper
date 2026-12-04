import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { adapter, LOOKUP } from './adapter.js';
import { parseCotReply } from './parser.js';

const fixture = (name: string) => readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8');
const found = fixture('found.json');
const missing = fixture('not-found.json');
const reply = JSON.parse(found);
const withMovements = (movements: unknown) => JSON.stringify({ ...reply, data: { movements } });
const environment = (fetcher: typeof fetch) => ({ fetcher, recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });
const refusal = JSON.stringify({ result: false, data: { issues: [{ path: ['codEnc'], message: 'Invalid', code: 'invalid_string' }] },
  errorCode: 2003, message: 'Some body parameters are missing or are incorrect', errorName: 'ws.validation_error' });

describe('COT Encomiendas', () => {
  it('reads the movements newest first, staged by the shared wording rules, with the one terminal a movement names', () => {
    const result = parseCotReply(found, ' cotex 990000000001 ');
    expect(result.events!.map(({ time, description, location, stage }) => [time, description, location, stage])).toEqual([
      ['2026-03-15T13:05:12.000Z', 'Entregado', 'Colonia', 'delivered'],
      ['2026-03-14T14:40:00.000Z', 'Disponible para retirar', 'Colonia', 'ready_for_pickup'],
      ['2026-03-14T11:02:31.000Z', 'En viaje', undefined, undefined],
      ['2026-03-13T15:20:09.000Z', 'Recibido en agencia', 'Montevideo', 'in_transit'],
    ]);
    expect(result).toEqual(expect.objectContaining({ status: 'delivered', current_stage: 'delivered', current_stage_source: 'wording:language',
      last_status_text: 'Entregado', last_update: '2026-03-15T13:05:12.000Z', expected_delivery: null }));
    expect(result).not.toHaveProperty('last_update_local');
  });

  it('keeps a time without an offset as a wall clock and reads each movement once', () => {
    const rows = [{ status: 'En viaje', origin: 'Montevideo', destination: 'Colonia', date: '2026-03-14 08:02:31' },
      { status: 'En viaje', origin: 'Montevideo', destination: 'Colonia', date: '2026-03-14 08:02:31' }];
    const result = parseCotReply(withMovements(rows), 'COT-990001');
    expect(result.events).toEqual([{ local_time: '2026-03-14T08:02:31', description: 'En viaje' }]);
    expect(result).toEqual(expect.objectContaining({ status: 'unknown', last_update: null, last_update_local: '2026-03-14T08:02:31' }));
    expect(parseCotReply(withMovements([{ ...rows[0], date: '2026-03-14T08:02:31-03:00' }]), 'COT-990001').events![0])
      .toEqual(expect.objectContaining({ time: '2026-03-14T11:02:31.000Z' }));
  });

  it('reads no movements as not found and a refusal as inconclusive', () => {
    expect(() => parseCotReply(missing, 'COTEX000000000001')).toThrow(expect.objectContaining({ kind: 'not_found' }));
    expect(() => parseCotReply(JSON.stringify({ result: false, data: null, errorCode: 1, errorName: 'ws.maintenance' }), 'COT-990001'))
      .toThrow(expect.objectContaining({ kind: 'indeterminate' }));
  });

  it('refuses replies it cannot read', () => {
    for (const body of ['<html></html>', '[]', JSON.stringify({ result: true }), JSON.stringify({ result: true, data: { movements: {} } }),
      withMovements(['x']), withMovements([{ status: '', date: '2026-03-14T08:02:31Z' }]),
      withMovements([{ status: 'En viaje', date: '14/03/2026 08:02' }]), withMovements([{ status: 'En viaje', date: '2026-02-30T08:02:31Z' }])]) {
      expect(() => parseCotReply(body, 'COT-990001'), body.slice(0, 60)).toThrow(expect.objectContaining({ kind: 'schema' }));
    }
  });

  it('asks the code in the address, as the page does, and refuses a shape the service cannot hold', async () => {
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async () => new Response(missing, { status: 200 }));
    const tracker = adapter(environment(fetcher));
    await expect(tracker.track({ number: 'cotex 0000 0000 0001' })).rejects.toMatchObject({ kind: 'not_found' });
    await expect(tracker.recognize!('COTEX000000000001')).resolves.toEqual({ known: false });
    const [[url, init]] = fetcher.mock.calls as [[string, RequestInit]];
    expect(String(url)).toBe(`${LOOKUP}?codEnc=COTEX000000000001`);
    expect(init).toMatchObject({ method: 'GET' });
    await expect(adapter(environment(vi.fn<typeof fetch>().mockResolvedValue(new Response(found, { status: 200 })))).recognize!('COT-990001'))
      .resolves.toMatchObject({ known: true });
    for (const number of ['COT', 'COTEX', 'COT.1', 'COT/1', 'C'.repeat(50) + '1']) {
      await expect(tracker.track({ number }), number).rejects.toMatchObject({ kind: 'invalid_input' });
    }
    expect(fetcher).toHaveBeenCalledTimes(2);
  });

  it('reads the service validation refusal as invalid input, another HTTP answer as an unavailable tracker, and 429 as a rate limit', async () => {
    const answer = (body: string, status: number) => adapter(environment(vi.fn<typeof fetch>().mockResolvedValue(new Response(body, { status }))));
    await expect(answer(refusal, 400).track({ number: 'COT-990001' })).rejects.toMatchObject({ kind: 'invalid_input' });
    await expect(answer('Bad Request', 400).track({ number: 'COT-990001' })).rejects.toMatchObject({ kind: 'transport' });
    await expect(answer('<title>Forbidden</title>', 403).track({ number: 'COT-990001' })).rejects.toMatchObject({ kind: 'transport' });
    await expect(answer('', 429).track({ number: 'COT-990001' })).rejects.toMatchObject({ kind: 'rate_limited' });
  });
});
