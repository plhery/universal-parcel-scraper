import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { adapter, LOOKUP } from './adapter.js';
import { parseDomesaReply } from './parser.js';
import { viewerText } from '../../testing/viewerText.js';

const fixture = (name: string) => readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8');
const found = fixture('found.json');
const missing = fixture('not-found.json');
const row = JSON.parse(found)[0];
const withRow = (fields: Record<string, unknown>) => JSON.stringify([{ ...row, ...fields }]);
const environment = (fetcher: typeof fetch) => ({ fetcher, recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });

describe('Domesa', () => {
  it('reads the scans newest first at their wall clocks, once each, at their offices, staged by the shared wording rules', () => {
    const result = parseDomesaReply(found, ' 999000000001 ');
    expect(result.events!.map(({ local_time, location, description, stage }) => [local_time, location, description, stage])).toEqual([
      ['2026-03-16T11:05:12', '1 OFI CARACAS', 'ENTREGADO', 'delivered'],
      ['2026-03-16T08:30:05', '1 OFI CARACAS', 'ENVIO EN RUTA DE ENTREGA', 'out_for_delivery'],
      ['2026-03-14T07:15:44', '1 OFI CARACAS', 'RECIBIDO EN OFICINA DE DESTINO', 'in_transit'],
      ['2026-03-13T18:02:00', '10 OFI VALENCIA', 'ENVIO EN TRANSITO', 'in_transit'],
      ['2026-03-13T09:41:27', '10 OFI VALENCIA', 'GUIA ADMITIDA', 'accepted'],
    ]);
    expect(result).toMatchObject({ status: 'delivered', current_stage: 'delivered', current_stage_source: 'wording:language',
      last_status_text: 'ENTREGADO', last_update: null, last_update_local: '2026-03-16T11:05:12', expected_delivery: null, weight_kg: 1.25 });
    expect(result.events!.every((event) => !event.time)).toBe(true);
    expect(result).toMatchObject({ receiver_address: 'CARACAS', signed_by: 'PERSONA DE PRUEBA' });
    expect(viewerText(result)).not.toMatch(/CARACAS|PERSONA DE PRUEBA/);
    expect(parseDomesaReply(withRow({ personaentrega: '-' }), '999000000001')).not.toHaveProperty('signed_by');
    expect(parseDomesaReply(withRow({ personaentrega: 'CLIENTE' }), '999000000001').signed_by).toBe('Recipient');
    // The page leaves out the sender and the recipient.
    expect(JSON.stringify(result)).not.toMatch(/REMITENTE|DESTINATARIO|EJEMPLO|:"VALENCIA"/);
  });

  it('keeps the promised day until delivery, and reads a status without scans as a summary', () => {
    const moving = parseDomesaReply(withRow({ estatus: 'EN TRANSITO', gestiones: row.gestiones.slice(0, 4) }), '999000000001');
    expect(moving).toMatchObject({ status: 'in_transit', current_stage: 'in_transit', last_status_text: 'EN TRANSITO', expected_delivery: '2026-03-17' });
    expect(moving).not.toHaveProperty('signed_by');
    const unworded = parseDomesaReply(withRow({ estatus: 'EN PROCESO', gestiones: row.gestiones.slice(0, 5) }), '999000000001');
    expect(unworded).toMatchObject({ current_stage: 'out_for_delivery', current_stage_source: 'wording:language', last_status_text: 'EN PROCESO' });
    const summary = parseDomesaReply(withRow({ estatus: 'EN TRANSITO', gestiones: [], pesofisico: '' }), '999000000001');
    expect(summary).toEqual({
      status: 'in_transit', current_stage: 'in_transit', current_stage_source: 'wording:language', last_status_text: 'EN TRANSITO',
      last_update: null, expected_delivery: '2026-03-17', receiver_address: 'CARACAS', summary_only: true, events: [] });
    expect(viewerText(summary)).not.toMatch(/CARACAS/);
  });

  it('reads the unknown row as not found, a guía without status or scans as no history, and another guía as inconclusive', () => {
    expect(() => parseDomesaReply(missing, '999999999999')).toThrow(expect.objectContaining({ kind: 'not_found' }));
    expect(() => parseDomesaReply('null', '999999999999')).toThrow(expect.objectContaining({ kind: 'not_found' }));
    expect(() => parseDomesaReply(missing, '999999999998')).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    expect(() => parseDomesaReply(found, '999000000002')).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    expect(() => parseDomesaReply(JSON.stringify([row, row]), '999000000001')).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    expect(() => parseDomesaReply(withRow({ estatus: '', gestiones: [] }), '999000000001')).toThrow(expect.objectContaining({ name: 'NoHistoryError' }));
  });

  it('refuses replies it cannot read', () => {
    for (const body of ['<html></html>', '{}', '[]', '["x"]', withRow({ gestiones: {} }), withRow({ gestiones: ['x'] }),
      withRow({ gestiones: [{ gestion: 'ENTREGADO', fecha: '16/03/2026 11:05' }] }), withRow({ gestiones: [{ gestion: 'ENTREGADO', fecha: '2026-02-30 11:05:12' }] })]) {
      expect(() => parseDomesaReply(body, '999000000001'), body.slice(0, 60)).toThrow(expect.objectContaining({ kind: 'schema' }));
    }
  });

  it('posts the guía alone as the tracking form does, and treats another HTTP answer as an unavailable tracker', async () => {
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async () => new Response(missing, { status: 200 }));
    const tracker = adapter(environment(fetcher));
    await expect(tracker.track({ number: '9999 9999 9999' })).rejects.toMatchObject({ kind: 'not_found' });
    await expect(tracker.recognize!('999999999999')).resolves.toEqual({ known: false });
    const [url, init] = fetcher.mock.calls[0]!;
    expect(String(url)).toBe(LOOKUP);
    expect(init).toMatchObject({ method: 'POST' });
    expect(Object.fromEntries(new URLSearchParams(String(init!.body)))).toEqual({ comprobante: '999999999999' });
    const answered = vi.fn<typeof fetch>().mockImplementation(async () => new Response(found, { status: 200 }));
    await expect(adapter(environment(answered)).recognize!('999000000001')).resolves.toMatchObject({ known: true });
    for (const number of ['12345', '9990000000011', 'DM999000001', '999,000001']) {
      await expect(tracker.track({ number }), number).rejects.toMatchObject({ kind: 'invalid_input' });
    }
    const throttled = vi.fn<typeof fetch>().mockResolvedValue(new Response('', { status: 429 }));
    await expect(adapter(environment(throttled)).track({ number: '999000000001' })).rejects.toMatchObject({ kind: 'rate_limited' });
    const moved = vi.fn<typeof fetch>().mockResolvedValue(new Response('', { status: 404 }));
    await expect(adapter(environment(moved)).track({ number: '999000000001' })).rejects.toMatchObject({ kind: 'transport' });
  });
});
