import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { adapter, LOOKUP } from './adapter.js';
import { parseCrcPostReply, readCrcPostDate } from './parser.js';

const fixture = (name: string) => readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8');
const found = fixture('found.json');
const missing = fixture('not-found.json');
const reply = JSON.parse(found);
const withFields = (fields: Record<string, unknown>) => JSON.stringify({ ...reply, ...fields });
const environment = (fetcher: typeof fetch) => ({ fetcher, recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });

describe('CRC Post', () => {
  it('reads the outcome and the dispatch at their wall clocks, with the town and province, and drops the address', () => {
    const result = parseCrcPostReply(found, ' crc2026030200001 ');
    expect(result.events!.map(({ local_time, location, description, stage }) => [local_time, location, description, stage])).toEqual([
      ['2026-03-05T10:32:00', 'NAPOLI (NA)', 'CONSEGNATO', 'delivered'],
      ['2026-03-02', undefined, 'Accettato', 'accepted'],
    ]);
    expect(result).toMatchObject({ status: 'delivered', current_stage: 'delivered', current_stage_source: 'wording:language',
      last_status_text: 'CONSEGNATO', last_update: null, last_update_local: '2026-03-05T10:32:00', expected_delivery: null });
    expect(result).not.toHaveProperty('summary_only');
    expect(JSON.stringify(result)).not.toMatch(/ESEMPIO|80100/);
    expect(result.events!.every((event) => !event.time)).toBe(true);
  });

  it('reads day-first dates and stated offsets, and keeps an undated outcome as the current state without a clock', () => {
    expect(readCrcPostDate('05/03/2026 10:32')).toEqual({ local_time: '2026-03-05T10:32:00' });
    expect(readCrcPostDate('5.3.2026')).toEqual({ local_time: '2026-03-05' });
    expect(readCrcPostDate('2026-03-05T09:32:00.000Z')).toEqual({ time: '2026-03-05T09:32:00.000Z' });
    expect(readCrcPostDate('2026-03-05T10:32:00+01:00')).toEqual({ time: '2026-03-05T09:32:00.000Z' });
    expect(readCrcPostDate('—')).toBeUndefined();
    expect(readCrcPostDate(null)).toBeUndefined();
    const undated = parseCrcPostReply(withFields({ esito: 'Destinatario assente', data_esito: null }), 'CRC2026030200001');
    expect(undated).toMatchObject({ current_stage: 'failed_attempt', last_status_text: 'Destinatario assente', last_update: null });
    expect(undated).not.toHaveProperty('last_update_local');
    expect(undated.events!.map((event) => event.description)).toEqual(['Accettato']);
    const bare = parseCrcPostReply(withFields({ esito: 'In lavorazione', data_esito: '', data_accettazione: '' }), 'CRC2026030200001');
    expect(bare).toMatchObject({ status: 'unknown', last_status_text: 'In lavorazione', last_update: null, summary_only: true, events: [] });
    const dispatched = parseCrcPostReply(withFields({ esito: '', data_esito: '' }), 'CRC2026030200001');
    expect(dispatched).toMatchObject({ current_stage: 'accepted', last_status_text: 'Accettato', last_update_local: '2026-03-02' });
  });

  it('reads a miss as not found, an item without an outcome or dispatch as no history, and another barcode or a refusal as inconclusive', () => {
    expect(() => parseCrcPostReply(missing, 'ZZ0000000001')).toThrow(expect.objectContaining({ kind: 'not_found' }));
    expect(() => parseCrcPostReply(missing, 'ZZ0000000002')).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    expect(() => parseCrcPostReply(withFields({ esito: '—', data_esito: '—', data_accettazione: '—' }), 'CRC2026030200001'))
      .toThrow(expect.objectContaining({ name: 'NoHistoryError' }));
    expect(() => parseCrcPostReply(JSON.stringify({ found: false, error: 'Errore interno' }), 'CRC2026030200001'))
      .toThrow(expect.objectContaining({ kind: 'indeterminate' }));
  });

  it('refuses replies it cannot read', () => {
    for (const body of ['<html></html>', '[]', JSON.stringify({ esito: 'CONSEGNATO' }), withFields({ barcode: 5 }),
      withFields({ data_esito: '2026-02-30' }), withFields({ data_esito: 'ieri' }), withFields({ data_accettazione: 20260302 })]) {
      expect(() => parseCrcPostReply(body, 'CRC2026030200001'), body.slice(0, 60)).toThrow(expect.objectContaining({ kind: 'schema' }));
    }
  });

  it('asks the function as the home page does, and treats a refused code as invalid and another HTTP answer as an unavailable tracker', async () => {
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async () => new Response(missing, { status: 200 }));
    const tracker = adapter(environment(fetcher));
    await expect(tracker.track({ number: 'zz00 0000 0001' })).rejects.toMatchObject({ kind: 'not_found' });
    await expect(tracker.recognize!('ZZ0000000001')).resolves.toEqual({ known: false });
    expect(String(fetcher.mock.calls[0]![0])).toBe(`${LOOKUP}?barcode=ZZ0000000001`);
    const answered = vi.fn<typeof fetch>().mockImplementation(async () => new Response(found, { status: 200 }));
    await expect(adapter(environment(answered)).recognize!('CRC2026030200001')).resolves.toMatchObject({ known: true });
    for (const number of ['CRC2026;0001', 'ABCDEFGH', 'C1']) {
      await expect(tracker.track({ number }), number).rejects.toMatchObject({ kind: 'invalid_input' });
    }
    const refused = vi.fn<typeof fetch>().mockResolvedValue(new Response('{"found":false,"error":"Barcode non valido"}', { status: 400 }));
    await expect(adapter(environment(refused)).track({ number: 'CRC2026030200001' })).rejects.toMatchObject({ kind: 'invalid_input' });
    const throttled = vi.fn<typeof fetch>().mockResolvedValue(new Response('', { status: 429 }));
    await expect(adapter(environment(throttled)).track({ number: 'CRC2026030200001' })).rejects.toMatchObject({ kind: 'rate_limited' });
    const moved = vi.fn<typeof fetch>().mockResolvedValue(new Response('Function not found', { status: 404 }));
    await expect(adapter(environment(moved)).track({ number: 'CRC2026030200001' })).rejects.toMatchObject({ kind: 'transport' });
  });
});
