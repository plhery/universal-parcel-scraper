import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { adapter, LOOKUP } from './adapter.js';
import { parseOcolchonespackReply } from './parser.js';

const fixture = (name: string) => readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8');
const found = fixture('found.json');
const missing = fixture('not-found.json');
const reply = JSON.parse(found);
const withData = (index: number, value: unknown) => JSON.stringify({ ...reply, data: reply.data.map((item: unknown, at: number) => (at === index ? value : item)) });
const environment = (fetcher: typeof fetch) => ({ fetcher, recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });

describe('Ocolchonespack', () => {
  it('reads the statuses and comments newest first at their wall clocks, each comment at the place of the status before it', () => {
    const result = parseOcolchonespackReply(found, ' oco0100000001 ');
    expect(result.events!.map(({ local_time, location, description, stage }) => [local_time, location, description, stage])).toEqual([
      ['2026-03-06T13:05:00', 'Ciudad de México', 'Completado', 'delivered'],
      ['2026-03-05T09:30:00', 'Guadalupe, Zacatecas', 'Llegó al centro de distribución', undefined],
      ['2026-03-03T18:40:00', 'Guadalupe, Zacatecas', 'En Transito', 'in_transit'],
      ['2026-03-02T12:00:00', 'Guadalupe, Zacatecas', 'Recolección programada en el almac...', undefined],
      ['2026-03-02T10:15:00', 'Guadalupe, Zacatecas', 'Por Recolectar', 'registered'],
    ]);
    expect(result).toMatchObject({ status: 'delivered', current_stage: 'delivered', current_stage_source: 'carrier_map',
      last_status_text: 'Completado', last_update: null, last_update_local: '2026-03-06T13:05:00', expected_delivery: null });
    expect(result.events!.every((event) => !event.time)).toBe(true);
    // The sale's reference stays out of the result.
    expect(JSON.stringify(result)).not.toContain('EXAMPLE-0001');
  });

  it('takes the stage from the latest status, a comment after it leaving it, and reads other wording by the shared rules', () => {
    const later = withData(2, [{ comentario: 'Cliente solicita llamada', fecha: '2026-03-07 09:00:00' }]);
    expect(parseOcolchonespackReply(later, 'OCO0100000001')).toMatchObject({ current_stage: 'delivered', last_status_text: 'Cliente solicita llamada',
      last_update_local: '2026-03-07T09:00:00' });
    const cancelled = withData(1, [{ statusEnvio: 'Cancelado', ubicacion: '', fecha: '2026-03-04' }]);
    expect(parseOcolchonespackReply(cancelled, 'OCO0100000001')).toMatchObject({ status: 'exception', current_stage: 'exception',
      last_update_local: '2026-03-05T09:30:00' });
    const worded = parseOcolchonespackReply(withData(1, [{ statusEnvio: 'Entregado', ubicacion: 'Zacatecas', fecha: '2026-03-04T10:00:00-06:00' }]), 'OCO0100000001');
    expect(worded.events!.find((event) => event.description === 'Entregado')).toMatchObject({ time: '2026-03-04T16:00:00.000Z', stage: 'delivered', stage_source: 'wording:language' });
    expect(parseOcolchonespackReply(withData(1, [{ statusEnvio: 'Revisión', ubicacion: 'Zacatecas', fecha: '2026-03-04 10:00' }]), 'OCO0100000001'))
      .toMatchObject({ status: 'unknown' });
  });

  it('reads status 204 as not found, a guide without rows as no history, and a refusal or another guide as inconclusive', () => {
    expect(() => parseOcolchonespackReply(missing, 'OCP0100000001')).toThrow(expect.objectContaining({ kind: 'not_found' }));
    expect(() => parseOcolchonespackReply(JSON.stringify({ ...reply, data: [reply.data[0], [], [], '1001', null, null, 'EXAMPLE-0001'] }), 'OCO0100000001'))
      .toThrow(expect.objectContaining({ name: 'NoHistoryError' }));
    expect(() => parseOcolchonespackReply(found, 'OCO0100000002')).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    for (const status of [202, 512, 3001]) {
      expect(() => parseOcolchonespackReply(JSON.stringify({ status, message: 'Error', data: null }), 'OCO0100000001'), String(status))
        .toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    }
  });

  it('refuses replies it cannot read', () => {
    for (const body of ['<html></html>', '[]', JSON.stringify({ status: '200', data: [] }), JSON.stringify({ status: 200, data: {} }),
      withData(1, {}), withData(1, ['x']), withData(2, [{ comentario: 'Nota', fecha: '02/03/2026 10:15' }]),
      withData(1, [{ statusEnvio: 'En Transito', fecha: '2026-02-30 10:15:00' }])]) {
      expect(() => parseOcolchonespackReply(body, 'OCO0100000001'), body.slice(0, 60)).toThrow(expect.objectContaining({ kind: 'schema' }));
    }
    expect(() => parseOcolchonespackReply('<html><title>Just a moment...</title></html>', 'OCO0100000001')).toThrow(expect.objectContaining({ kind: 'challenge' }));
  });

  it('posts the guide as the guide page does, and treats another HTTP answer as an unavailable tracker', async () => {
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async () => new Response(missing, { status: 200 }));
    const tracker = adapter(environment(fetcher));
    await expect(tracker.track({ number: 'ocp 0100 000001' })).rejects.toMatchObject({ kind: 'not_found' });
    await expect(tracker.recognize!('OCP0100000001')).resolves.toEqual({ known: false });
    const [url, init] = fetcher.mock.calls[0]!;
    expect(String(url)).toBe(LOOKUP);
    expect(init).toMatchObject({ method: 'POST' });
    expect(Object.fromEntries(new URLSearchParams(String(init!.body)))).toEqual({ guia: 'OCP0100000001' });
    const answered = vi.fn<typeof fetch>().mockImplementation(async () => new Response(found, { status: 200 }));
    await expect(adapter(environment(answered)).recognize!('OCO0100000001')).resolves.toMatchObject({ known: true });
    for (const number of ['OCO01;0001', 'ABCDEFGH', 'OC1']) {
      await expect(tracker.track({ number }), number).rejects.toMatchObject({ kind: 'invalid_input' });
    }
    const throttled = vi.fn<typeof fetch>().mockResolvedValue(new Response('', { status: 429 }));
    await expect(adapter(environment(throttled)).track({ number: 'OCO0100000001' })).rejects.toMatchObject({ kind: 'rate_limited' });
    const checked = vi.fn<typeof fetch>().mockResolvedValue(new Response('<title>Just a moment...</title>', { status: 403 }));
    await expect(adapter(environment(checked)).track({ number: 'OCO0100000001' })).rejects.toMatchObject({ kind: 'challenge' });
    const moved = vi.fn<typeof fetch>().mockResolvedValue(new Response('', { status: 404 }));
    await expect(adapter(environment(moved)).track({ number: 'OCO0100000001' })).rejects.toMatchObject({ kind: 'transport' });
  });
});
