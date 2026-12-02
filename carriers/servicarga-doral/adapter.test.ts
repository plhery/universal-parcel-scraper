import { describe, expect, it, vi } from 'vitest';
import { carrierIdFromName } from '../../core/catalog/hints.js';
import { detectCarrierMatch } from '../../core/detection/index.js';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { adapter, SERVICARGA } from './adapter.js';
import { DlcTracker, dlcLookupUrl, normalizeDlcNumber, parseDlcReply } from './dlc.js';

// A made-up guide, and the answers ServiCarga's API and another tenant's give for a guide they do not hold.
const UNKNOWN = 'TEST0000000001';
const NOT_FOUND = '{"status":false}';
const NO_STATES = '{"status":true,"states":[]}';
const state = (date: unknown, status: string, change: Record<string, unknown> = {}) => ({ status, date, notes: '', track: '',
  carrierName: '', hide: false, ...change });
const answer = (states: unknown[]) => JSON.stringify({ status: true, states });
// A synthetic found reply in the shape the guide search reads: states oldest first, one hidden.
const FOUND = answer([
  state('2026-11-17T14:30:12.000Z', 'Recibido en bodega Miami', { notes: 'Peso 2 lb' }),
  state(1_763_464_200_000, 'Interno', { hide: true }),
  state('2026-11-18 09:05', 'En tránsito a Colombia'),
  state('2026-11-20', 'Entregado a transportadora', { track: '00000000000001', carrierName: 'Servientrega' }),
]);
const reply = (body: string, init: ResponseInit = {}) => new Response(body, { status: 200, headers: { 'Content-Type': 'application/json' }, ...init });
const environment = (fetcher: typeof fetch) => ({ fetcher, recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });

describe('ServiCarga Miami on DLC', () => {
  it('takes the firm’s names and claims no shape', () => {
    for (const name of ['ServiCarga Miami', 'Servicarga Doral']) expect(carrierIdFromName(name), name).toBe('servicarga-doral');
    expect(detectCarrierMatch('MED0123001').candidates ?? []).not.toContain('servicarga-doral');
  });

  it('asks the tenant’s API as its guide search does, and reads a bare failure and an empty list as not found', async () => {
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async () => reply(NOT_FOUND));
    await expect(adapter(environment(fetcher)).track({ number: ` ${UNKNOWN.toLowerCase()} ` })).rejects.toMatchObject({ kind: 'not_found' });
    expect(String(fetcher.mock.calls[0]![0])).toBe(`https://api-new.logisticscargo.net/searchStatusGuide?guide=${UNKNOWN}`);
    expect(fetcher.mock.calls[0]![1]).toMatchObject({ redirect: 'manual', signal: expect.any(AbortSignal) });
    expect(fetcher.mock.calls[0]![1]).not.toHaveProperty('body');
    expect(() => parseDlcReply(NO_STATES, UNKNOWN, SERVICARGA)).toThrow(expect.objectContaining({ kind: 'not_found' }));
    expect(() => parseDlcReply('{"status":false,"code":"GNF","message":"Guide not found"}', UNKNOWN, SERVICARGA))
      .toThrow(expect.objectContaining({ kind: 'not_found' }));
    await expect(adapter(environment(fetcher)).recognize!(UNKNOWN)).resolves.toEqual({ known: false });
  });

  it('reads the visible states newest first, each on its instant, wall clock or day, with its notes and the onward carrier', () => {
    const result = parseDlcReply(FOUND, UNKNOWN, SERVICARGA);
    expect(result.events!.map((event) => [event.time, event.local_time, event.description])).toEqual([
      [undefined, '2026-11-20', 'Entregado a transportadora'],
      [undefined, '2026-11-18T09:05:00', 'En tránsito a Colombia'],
      ['2026-11-17T14:30:12.000Z', undefined, 'Recibido en bodega Miami: Peso 2 lb'],
    ]);
    expect(result).toMatchObject({ last_status_text: 'Entregado a transportadora', last_update: null, last_update_local: '2026-11-20',
      expected_delivery: null, delivery_carrier: carrierIdFromName('Servientrega'), delivery_tracking_number: '00000000000001' });
    expect(JSON.stringify(result)).not.toMatch(/Interno/u);
  });

  it('keeps an instant from a timestamp, and names no onward carrier the catalog does not know', () => {
    const result = parseDlcReply(answer([state(1_763_464_200_000, 'Entregado', { track: 'ABC123456', carrierName: 'Mensajero local' })]), UNKNOWN, SERVICARGA);
    expect(result).toMatchObject({ last_update: '2025-11-18T11:10:00.000Z', current_stage: 'delivered' });
    expect(result).not.toHaveProperty('last_update_local');
    expect(result).not.toHaveProperty('delivery_carrier');
    expect(result).not.toHaveProperty('delivery_tracking_number');
  });

  it('drops repeated and empty states, and keeps a list that already comes newest first', () => {
    const states = [state('2026-11-20 08:15:00', 'Entregado'), state('2026-11-17 17:30:12', 'Recibido'), state('2026-11-17 17:30:12', 'Recibido'),
      state('2026-11-18 09:05:00', '')];
    expect(parseDlcReply(answer(states), UNKNOWN, SERVICARGA).events!.map((event) => event.description)).toEqual(['Entregado', 'Recibido']);
  });

  it('never reads a failure, a hidden-only or a malformed reply as not found', () => {
    const read = (body: string) => () => parseDlcReply(body, UNKNOWN, SERVICARGA);
    expect(read('{"status":false,"code":"NPB","message":"Not params body"}')).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    expect(read(answer([state('2026-11-20', 'Interno', { hide: true })]))).toThrow(expect.objectContaining({ name: 'NoHistoryError' }));
    expect(read('{"states":[]}')).toThrow(expect.objectContaining({ kind: 'schema' }));
    expect(read('{"status":true}')).toThrow(expect.objectContaining({ kind: 'schema' }));
    expect(read(answer([state('20/11/2026', 'x')]))).toThrow(expect.objectContaining({ kind: 'schema' }));
    expect(read(answer([state('2026-02-30', 'x')]))).toThrow(expect.objectContaining({ kind: 'schema' }));
    expect(read(answer([state(12, 'x')]))).toThrow(expect.objectContaining({ kind: 'schema' }));
    expect(read('<html><title>Just a moment...</title></html>')).toThrow(expect.objectContaining({ kind: 'challenge' }));
    expect(read('<html>error</html>')).toThrow(expect.objectContaining({ kind: 'schema' }));
  });

  it('reads any status but 200 as the tracker being unavailable', async () => {
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async () => reply('<html>Not Found</html>', { status: 404 }));
    await expect(new DlcTracker(SERVICARGA, { fetcher }).fetch(UNKNOWN, { budgetMs: 5000 })).rejects.toMatchObject({ kind: 'transport' });
  });

  it('sends nothing for a guide the lookup cannot be asked for, and refuses an API base off DLC', async () => {
    const fetcher = vi.fn<typeof fetch>();
    for (const number of ['', 'TEST', `${UNKNOWN},${UNKNOWN}`, '1'.repeat(41), 'ABCDEFG', `${UNKNOWN}&guide=x`]) {
      await expect(adapter(environment(fetcher)).track({ number }), number).rejects.toMatchObject({ kind: 'invalid_input' });
    }
    expect(fetcher).not.toHaveBeenCalled();
    expect(normalizeDlcNumber('med 0123001', SERVICARGA)).toBe('MED0123001');
    expect(() => dlcLookupUrl({ ...SERVICARGA, api: 'https://api-new.logisticscargo.net/' }, UNKNOWN)).toThrow(TypeError);
    expect(() => dlcLookupUrl({ ...SERVICARGA, api: 'https://api-new.example.net' }, UNKNOWN)).toThrow(TypeError);
  });
});
