import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { viewerText } from '../../testing/viewerText.js';
import { adapter, LOOKUP } from './adapter.js';
import { parseTinypackReply, tinypackQuery } from './parser.js';

const fixture = (name: string) => readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8');
const found = fixture('found.json');
const missing = fixture('not-found.json');
const reply = JSON.parse(found);
const record = reply[0][0];
const GUIA = 'MZL123456';
const withRecord = (fields: Record<string, unknown>, moves: unknown = reply[1]) => JSON.stringify([[{ ...record, ...fields }], moves]);
const environment = (fetcher: typeof fetch) => ({ fetcher, recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });

describe('TinyPack', () => {
  it('reads the documentation, each branch move once and the delivery newest first at their wall clocks', () => {
    const result = parseTinypackReply(found, ' mzl 0123456 ');
    expect(result.events!.map(({ local_time, description, location, stage }) => [local_time, description, location ?? null, stage])).toEqual([
      ['2026-03-05T13:45:10', 'Entregado', null, 'delivered'],
      ['2026-03-04', 'Llegó a GUADALAJARA', 'GUADALAJARA', 'in_transit'],
      ['2026-03-03', 'Salió de CULIACAN', 'CULIACAN', 'in_transit'],
      ['2026-03-03', 'Llegó a CULIACAN', 'CULIACAN', 'in_transit'],
      ['2026-03-02', 'Salió de MAZATLAN', 'MAZATLAN', 'in_transit'],
      ['2026-03-02', 'Guía documentada', null, 'registered'],
    ]);
    expect(result).toMatchObject({ status: 'delivered', current_stage: 'delivered', current_stage_source: 'carrier_map',
      last_status_text: 'Entregado', last_update: null, last_update_local: '2026-03-05T13:45:10', expected_delivery: null });
    expect(result.events!.every((event) => !event.time)).toBe(true);
    expect(JSON.stringify(result)).not.toContain('PAGADO');
  });

  it('reads the sender, the recipient, their city and who received the parcel, the last three for the owner alone', () => {
    const result = parseTinypackReply(found, GUIA);
    expect(result).toMatchObject({ receiver_name: 'EXAMPLE RECIPIENT', receiver_address: 'GUADALAJARA', signed_by: 'EXAMPLE RECEIVER', sender_name: 'EXAMPLE SENDER' });
    expect(viewerText(result)).not.toMatch(/EXAMPLE RE|GUADALAJARA/);
    const empty = parseTinypackReply(withRecord({ NOMBREO: '', NOMBRED: 'N/A', CIUDADD: null, QUIEN_REC: ' ' }), GUIA);
    for (const field of ['receiver_name', 'receiver_address', 'signed_by', 'sender_name']) expect(empty).not.toHaveProperty(field);
    // Only a delivery has someone who received it.
    expect(parseTinypackReply(withRecord({ CODIGO_EVENTO: 8 }), GUIA)).not.toHaveProperty('signed_by');
  });

  it('stages the guía by its status code, a guía to collect at its destination branch as ready for pickup', () => {
    const moving = (CODIGO_EVENTO: number, TIPOENVIO = 'E.A.D.') => parseTinypackReply(withRecord({ CODIGO_EVENTO, TIPOENVIO, FECHA_ENT: '0000-00-00' }), GUIA);
    expect(moving(6)).toMatchObject({ status: 'out_for_delivery', current_stage: 'out_for_delivery', last_status_text: 'En Ruta' });
    expect(moving(6).events![0]).toMatchObject({ description: 'Llegó a GUADALAJARA' });
    expect(moving(1)).toMatchObject({ current_stage: 'in_transit', last_status_text: 'En Destino' });
    expect(moving(1, 'OCURRE')).toMatchObject({ status: 'out_for_delivery', current_stage: 'ready_for_pickup' });
    expect(moving(3)).toMatchObject({ current_stage: 'accepted', last_status_text: 'En Origen' });
    expect(moving(99)).toMatchObject({ current_stage: 'in_transit', current_stage_source: 'carrier_map', last_status_text: 'Llegó a GUADALAJARA' });
    // A delivery without its hour keeps its day; a move dated after the destination branch received the guía is not listed.
    const late = parseTinypackReply(withRecord({ HORA_ENT: '' }, [...reply[1], { CYDTipoMov: 1, CYDSucursal: 'GUADALAJARA', GESUCodigo: 9, CYDFecha: '2026-03-06' }]), GUIA);
    expect(late.events!.map((event) => [event.local_time, event.description]).slice(0, 2)).toEqual([['2026-03-05', 'Entregado'], ['2026-03-04', 'Llegó a GUADALAJARA']]);
  });

  it('asks as the tracking page does, its 00 after a prefix ending in L, and binds the reply to the whole guía', () => {
    expect(tinypackQuery('MZL123456')).toBe('mzl00123456');
    expect(tinypackQuery('CUL7')).toBe('cul007');
    expect(tinypackQuery('GDL0123')).toBe('gdl000123');
    expect(tinypackQuery('HL123')).toBe('HL123');
    expect(tinypackQuery('MZT123')).toBe('MZT123');
    expect(tinypackQuery('ABCDL1')).toBe('ABCDL1');
    expect(parseTinypackReply(found, 'MZL00123456')).toMatchObject({ current_stage: 'delivered' });
    for (const other of ['MZL1234567', 'MZT123456', 'GDL123456']) {
      expect(() => parseTinypackReply(found, other), other).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    }
  });

  it('reads the error row as not found, a record without dates or moves as no history, and another error as inconclusive', () => {
    expect(() => parseTinypackReply(missing, 'ZZQ987654321', 404)).toThrow(expect.objectContaining({ kind: 'not_found' }));
    expect(() => parseTinypackReply(JSON.stringify([[{ ERROR: 1, MsgError: 'Servicio no disponible' }]]), GUIA)).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    for (const body of ['<html>Not Found</html>', JSON.stringify({ message: 'Not Found' })]) {
      expect(() => parseTinypackReply(body, GUIA, 404)).toThrow(expect.objectContaining({ kind: 'transport' }));
    }
    const listed = withRecord({ CODIGO_EVENTO: 3, CP_FECHA: '0000-00-00', FECHA_ENT: '0000-00-00' }, []);
    expect(() => parseTinypackReply(listed, GUIA)).toThrow(expect.objectContaining({ name: 'NoHistoryError' }));
  });

  it('refuses replies it cannot read', () => {
    for (const body of ['<html></html>', '{}', '[[]]', '[["x"]]', withRecord({}, {}), withRecord({}, ['x']),
      withRecord({}, [{ CYDTipoMov: 1, CYDSucursal: 'MAZATLAN', CYDFecha: '02/03/2026' }]), withRecord({}, [{ CYDTipoMov: 1, CYDFecha: '2026-03-02' }]),
      withRecord({ CP_FECHA: '2026-02-30' }), withRecord({ FECHA_ENT: '2026-03-05', HORA_ENT: '25:00:00' })]) {
      expect(() => parseTinypackReply(body, GUIA), body.slice(0, 60)).toThrow(expect.objectContaining({ kind: 'schema' }));
    }
  });

  it('asks for the guía alone, and treats another HTTP answer as an unavailable tracker', async () => {
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async () => new Response(missing, { status: 404 }));
    const tracker = adapter(environment(fetcher));
    await expect(tracker.track({ number: 'zzq 987654321' })).rejects.toMatchObject({ kind: 'not_found' });
    await expect(tracker.recognize!('ZZQ987654321')).resolves.toEqual({ known: false });
    expect(String(fetcher.mock.calls[0]![0])).toBe(`${LOOKUP}?TramaDeCPoEmbarque=ZZQ987654321`);
    const answered = vi.fn<typeof fetch>().mockImplementation(async () => new Response(found, { status: 200 }));
    await expect(adapter(environment(answered)).track({ number: GUIA })).resolves.toMatchObject({ current_stage: 'delivered' });
    expect(String(answered.mock.calls[0]![0])).toBe(`${LOOKUP}?TramaDeCPoEmbarque=mzl00123456`);
    await expect(adapter(environment(answered)).recognize!(GUIA)).resolves.toMatchObject({ known: true });
    for (const number of ['25E123456', 'ABCDEF1', 'M123', 'MZL', 'MZL123456789012345', 'MZL-123']) {
      await expect(tracker.track({ number }), number).rejects.toMatchObject({ kind: 'invalid_input' });
    }
    const throttled = vi.fn<typeof fetch>().mockResolvedValue(new Response('', { status: 429 }));
    await expect(adapter(environment(throttled)).track({ number: GUIA })).rejects.toMatchObject({ kind: 'rate_limited' });
    const refused = vi.fn<typeof fetch>().mockResolvedValue(new Response('{"errors":{}}', { status: 400 }));
    await expect(adapter(environment(refused)).track({ number: GUIA })).rejects.toMatchObject({ kind: 'transport' });
  });
});
