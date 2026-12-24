import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { viewerText } from '../../testing/viewerText.js';
import { adapter, LOOKUP } from './adapter.js';
import { parseTransgoReply } from './parser.js';

const fixture = (name: string) => readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8');
const found = fixture('found.json');
const missing = fixture('not-found.json');
const reply = JSON.parse(found);
const withItems = (items: unknown[], details: unknown = reply.details) => JSON.stringify({ ...reply, details, items, total: items.length });
const item = (fields: Record<string, unknown>) => ({ oder: 1, code: 'RUT02', text: 'En ruta', created_at: '2026-03-04 08:05:51', updated_at: '2026-03-04 08:05:51', ...fields });
const environment = (fetcher: typeof fetch) => ({ fetcher, recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });

describe('TransGo', () => {
  it('reads the movements newest first at their wall clocks, once each, staged by their wording or code', () => {
    const result = parseTransgoReply(found, ' tg2026030200001 ');
    expect(result.events!.map(({ local_time, description, provider_code, stage, stage_source }) => [local_time, description, provider_code, stage, stage_source])).toEqual([
      ['2026-03-04T13:22:10', 'Entregado', 'RUT10', 'delivered', 'wording:language'],
      ['2026-03-04T08:05:51', 'En ruta de entrega', 'RUT02', 'out_for_delivery', 'wording:language'],
      ['2026-03-02T17:40:05', 'Envío recolectado', 'REC01', 'accepted', 'carrier_map'],
      ['2026-03-02T09:14:22', 'Envío documentado', 'SUC01', 'registered', 'carrier_map'],
    ]);
    expect(result).toMatchObject({ status: 'delivered', current_stage: 'delivered', last_status_text: 'Entregado', last_update: null,
      last_update_local: '2026-03-04T13:22:10', expected_delivery: null });
    expect(result.events!.every((event) => !event.time && !event.location)).toBe(true);
  });

  it('reads an exception code, a day-first date and a stated offset, and names nobody before the delivery', () => {
    const named = { origin: 'LEON', destination: 'QUERETARO', reception: 'Example Receiver', delivery_person: 'Example Driver' };
    const result = parseTransgoReply(withItems([item({ oder: 1 }), item({ oder: 2, code: 'RUX07', text: 'Excepción', created_at: '05/03/2026 10:00' })], named), 'TG2026030200001');
    expect(result).toMatchObject({ status: 'exception', current_stage: 'exception', current_stage_source: 'carrier_map', last_update_local: '2026-03-05T10:00:00' });
    expect(result).toMatchObject({ receiver_address: 'QUERETARO' });
    expect(JSON.stringify(result)).not.toMatch(/Example|LEON/);
    const failed = parseTransgoReply(withItems([item({ code: 'RUX01', text: 'No entregado, domicilio cerrado' })]), 'TG2026030200001');
    expect(failed).toMatchObject({ current_stage: 'failed_attempt' });
    const instant = parseTransgoReply(withItems([item({ code: 'XYZ99', text: 'Movimiento', created_at: null, updated_at: '2026-03-04T08:05:51-06:00' })]), 'TG2026030200001');
    expect(instant).toMatchObject({ status: 'unknown', last_update: '2026-03-04T14:05:51.000Z', last_status_text: 'Movimiento' });
    expect(instant.events![0]).toMatchObject({ provider_code: 'XYZ99' });
    expect(instant.events![0]).not.toHaveProperty('stage');
  });

  it('reads who took a delivered guide, who brought it and its destination, as the page shows them', () => {
    const delivery = (details: Record<string, unknown>) => parseTransgoReply(withItems([item({ code: 'RUT10', text: 'Entregado' })], details), 'TG2026030200001');
    const result = delivery({ origin: 'LEON', destination: 'QUERETARO', reception: 'Ana Ejemplo', delivery_person: 'Luis Ejemplo' });
    expect(result).toMatchObject({ current_stage: 'delivered', receiver_address: 'QUERETARO', signed_by: 'Ana Ejemplo', courier_name: 'Luis Ejemplo' });
    expect(viewerText(result)).not.toMatch(/Ejemplo/);
    const odd = delivery({ destination: {}, reception: {}, delivery_person: null });
    for (const field of ['receiver_address', 'signed_by', 'courier_name']) expect(odd).not.toHaveProperty(field);
  });

  it('reads no movements with the tracker summary as not found, movements without wording as no history, and a bare empty list as inconclusive', () => {
    expect(() => parseTransgoReply(missing, 'TG000000000001')).toThrow(expect.objectContaining({ kind: 'not_found' }));
    expect(() => parseTransgoReply(withItems([item({ text: '' })]), 'TG2026030200001')).toThrow(expect.objectContaining({ name: 'NoHistoryError' }));
    expect(() => parseTransgoReply(withItems([], {}), 'TG2026030200001')).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    expect(() => parseTransgoReply(JSON.stringify({ message: 'Internal server error' }), 'TG2026030200001')).toThrow(expect.objectContaining({ kind: 'schema' }));
  });

  it('refuses replies it cannot read', () => {
    for (const body of ['<html></html>', '[]', JSON.stringify({ items: {} }), withItems(['x']), withItems([item({ created_at: 'ayer' })]),
      withItems([item({ created_at: '2026-02-30 10:32:00' })]), withItems([item({ created_at: '31/04/2026 10:32' })])]) {
      expect(() => parseTransgoReply(body, 'TG2026030200001'), body.slice(0, 60)).toThrow(expect.objectContaining({ kind: 'schema' }));
    }
  });

  it('asks the guide in the path with the page key, and treats another HTTP answer as an unavailable tracker', async () => {
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async () => new Response(missing, { status: 200 }));
    const tracker = adapter(environment(fetcher));
    await expect(tracker.track({ number: 'tg00 0000 0000 01' })).rejects.toMatchObject({ kind: 'not_found' });
    await expect(tracker.recognize!('TG000000000001')).resolves.toEqual({ known: false });
    const [url, init] = fetcher.mock.calls[0]!;
    expect(String(url)).toBe(`${LOOKUP}TG000000000001`);
    expect(init).toMatchObject({ method: 'GET' });
    expect(new Headers(init!.headers).get('x-api-key')).toBeTruthy();
    const answered = vi.fn<typeof fetch>().mockImplementation(async () => new Response(found, { status: 200 }));
    await expect(adapter(environment(answered)).recognize!('TG2026030200001')).resolves.toMatchObject({ known: true, finished: true });
    for (const number of ['TG2026/0302', 'ABCDEFGH', 'TG1']) {
      await expect(tracker.track({ number }), number).rejects.toMatchObject({ kind: 'invalid_input' });
    }
    const throttled = vi.fn<typeof fetch>().mockResolvedValue(new Response('', { status: 429 }));
    await expect(adapter(environment(throttled)).track({ number: 'TG2026030200001' })).rejects.toMatchObject({ kind: 'rate_limited' });
    const refused = vi.fn<typeof fetch>().mockResolvedValue(new Response('{"message":"Forbidden"}', { status: 403 }));
    await expect(adapter(environment(refused)).track({ number: 'TG2026030200001' })).rejects.toMatchObject({ kind: 'transport' });
  });
});
