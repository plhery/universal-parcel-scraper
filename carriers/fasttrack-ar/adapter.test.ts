import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { viewerText } from '../../testing/viewerText.js';
import { adapter, SERVICES } from './adapter.js';
import { parseFastTrackReply } from './parser.js';

const fixture = (name: string) => readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8');
const found = fixture('found.json');
const missing = fixture('not-found.json');
const failed = fixture('international-error.json');
const reply = JSON.parse(found);
const withShipment = (fields: Record<string, unknown>, top: Record<string, unknown> = {}) =>
  JSON.stringify({ ...reply, ...top, guia: { ...reply.guia, ...fields } });
const environment = (fetcher: typeof fetch) => ({ fetcher, recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });
const answers = (...replies: [string, number][]) => {
  const fetcher = vi.fn<typeof fetch>();
  for (const [body, status] of replies) fetcher.mockResolvedValueOnce(new Response(body, { status }));
  return fetcher;
};

describe('Fast Track', () => {
  it('reads the scans newest first at their wall clocks, once each, with who received the parcel for its owner', () => {
    const result = parseFastTrackReply(found, ' ft 0000000002 ');
    expect(result.events!.map(({ local_time, description, stage }) => [local_time, description, stage])).toEqual([
      ['2026-03-05T14:32:00', 'Entregado', 'delivered'],
      ['2026-03-05T08:05:00', 'En distribución: Salió a reparto', 'out_for_delivery'],
      ['2026-03-02T09:12:00', 'Ingresado', undefined],
    ]);
    expect(result).toMatchObject({ status: 'delivered', current_stage: 'delivered', current_stage_source: 'wording:language',
      last_status_text: 'Entregado', last_update: null, last_update_local: '2026-03-05T14:32:00', expected_delivery: '2026-03-06' });
    expect(result.events!.every((event) => !event.time)).toBe(true);
    expect(result.signed_by).toBe('EXAMPLE RECEIVER');
    expect(JSON.stringify(result.events)).not.toContain('EXAMPLE RECEIVER');
    expect(viewerText(result)).not.toContain('EXAMPLE RECEIVER');
  });

  it('takes the stage from the shipment state, else from the scans, and reads other date layouts', () => {
    const unread = parseFastTrackReply(withShipment({ estado: 'Procesando' }), 'FT0000000002');
    expect(unread).toMatchObject({ current_stage: 'delivered', current_stage_source: 'wording:language' });
    const iso = parseFastTrackReply(withShipment({ estado: '', fechas: [
      { estado: 'Ingresado', hora: '', fecha: '2026-03-02', descripcion: null },
      { estado: 'En camino', hora: '10:15:30', fecha: '2026-03-03', descripcion: null },
      { estado: '', fecha: '2026-03-04 11:20', descripcion: 'Retenido en aduana' },
    ] }, { fecha_pactada: null }), 'FT0000000002');
    expect(iso.events!.map(({ local_time, stage }) => [local_time, stage])).toEqual([
      ['2026-03-04T11:20:00', 'customs'], ['2026-03-03T10:15:30', 'in_transit'], ['2026-03-02', undefined]]);
    expect(iso).toMatchObject({ current_stage: 'customs', expected_delivery: null });
    // Only a delivered parcel has someone who received it.
    const waiting = parseFastTrackReply(withShipment({ estado: '', fechas: [{ estado: 'En camino', hora: '10:15', fecha: '2026-03-03', receptor: 'EXAMPLE RECEIVER' }] }), 'FT0000000002');
    expect(waiting).not.toHaveProperty('signed_by');
    expect(parseFastTrackReply(withShipment({ estado: '' }, { fecha_pactada: 'Sin fecha' }), 'FT0000000002')).toMatchObject({ expected_delivery: null });
  });

  it('reads the national message as not found, a shipment without scans as no history, and another error as inconclusive', () => {
    expect(() => parseFastTrackReply(missing, 'FT0000000001')).toThrow(expect.objectContaining({ kind: 'not_found' }));
    expect(() => parseFastTrackReply(withShipment({ fechas: [] }), 'FT0000000002')).toThrow(expect.objectContaining({ name: 'NoHistoryError' }));
    expect(() => parseFastTrackReply(JSON.stringify({ status: 'error', mensaje: 'Error interno' }), 'FT0000000002'))
      .toThrow(expect.objectContaining({ kind: 'indeterminate' }));
  });

  it('refuses replies it cannot read', () => {
    for (const body of ['<html></html>', '[]', failed, JSON.stringify({ status: 'ok', guia: [] }), withShipment({ fechas: {} }), withShipment({ fechas: ['x'] }),
      withShipment({ fechas: [{ estado: 'Ingresado', fecha: '31/02/2026', hora: '09:12' }] }),
      withShipment({ fechas: [{ estado: 'Ingresado', fecha: '02/03/2026', hora: 'mañana' }] }),
      withShipment({ fechas: [{ estado: 'Ingresado', fecha: '02/03/2026', hora: '25:00' }] })]) {
      expect(() => parseFastTrackReply(body, 'FT0000000002'), body.slice(0, 60)).toThrow(expect.objectContaining({ kind: 'schema' }));
    }
  });

  it('asks the national service, then the international one for a code the first does not hold', async () => {
    const both = answers([missing, 200], [found, 200]);
    await expect(adapter(environment(both)).track({ number: 'ft 0000 0000 02' })).resolves.toMatchObject({ current_stage: 'delivered' });
    expect(both.mock.calls.map(([url]) => String(url))).toEqual([`${SERVICES.nacional}?code=FT0000000002`, `${SERVICES.internacional}?code=FT0000000002`]);
    const national = answers([found, 200]);
    await expect(adapter(environment(national)).recognize!('FT0000000002')).resolves.toMatchObject({ known: true });
    expect(national).toHaveBeenCalledTimes(1);
    const unknown = answers([missing, 200], [missing, 200]);
    await expect(adapter(environment(unknown)).track({ number: 'FT0000000001' })).rejects.toMatchObject({ kind: 'not_found' });
    // The international service fails on a code it does not hold: that is not a missing parcel.
    const failing = answers([missing, 200], [failed, 500]);
    await expect(adapter(environment(failing)).track({ number: 'FT0000000001' })).rejects.toMatchObject({ kind: 'transport' });
  });

  it('refuses codes the services refuse, and reads a rate limit or another HTTP answer without asking further', async () => {
    const never = vi.fn<typeof fetch>();
    for (const number of ['FT-0000001', 'FT00001', 'FT0000000000000000001']) {
      await expect(adapter(environment(never)).track({ number }), number).rejects.toMatchObject({ kind: 'invalid_input' });
    }
    expect(never).not.toHaveBeenCalled();
    const refused = answers(['{"code":"rest_invalid_param","message":"Parámetro(s) no válido(s): code"}', 400]);
    await expect(adapter(environment(refused)).track({ number: 'FT0000000002' })).rejects.toMatchObject({ kind: 'invalid_input' });
    const throttled = answers(['{"code":"rate_limit_exceeded"}', 429]);
    await expect(adapter(environment(throttled)).track({ number: 'FT0000000002' })).rejects.toMatchObject({ kind: 'rate_limited' });
    expect(throttled).toHaveBeenCalledTimes(1);
    const moved = answers(['', 404]);
    await expect(adapter(environment(moved)).track({ number: 'FT0000000002' })).rejects.toMatchObject({ kind: 'transport' });
    expect(moved).toHaveBeenCalledTimes(1);
  });
});
