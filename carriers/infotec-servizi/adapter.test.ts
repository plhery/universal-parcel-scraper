import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { viewerText } from '../../testing/viewerText.js';
import { adapter, LOOKUP } from './adapter.js';
import { parseInfotecReply } from './parser.js';

const fixture = (name: string) => readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8');
const found = fixture('found.json');
const missing = fixture('not-found.json');
const reply = JSON.parse(found);
const item = reply.PRODOTTO;
const withItem = (fields: Record<string, unknown>) => JSON.stringify({ PRODOTTO: { ...item, ...fields } });
const withMovements = (Movimento: unknown) => withItem({ ListaMovimenti: { Movimento } });
const movement = (Data: unknown, Ora: unknown, Descrizione = 'In transito') => ({ Data, Ora, Descrizione, Coordinate: '' });
const environment = (fetcher: typeof fetch) => ({ fetcher, recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });

describe('Infotec Servizi', () => {
  it('reads the movements newest first at their wall clocks, once each, staged by the shared wording rules', () => {
    const result = parseInfotecReply(found, ' iszz-0000-0017 ');
    expect(result.events!.map(({ local_time, description, stage }) => [local_time, description, stage])).toEqual([
      ['2026-03-12T11:05:00', 'Consegnato', 'delivered'],
      ['2026-03-12T08:40:00', 'In consegna', 'out_for_delivery'],
      ['2026-03-11', 'In lavorazione presso il centro di smistamento', undefined],
      ['2026-03-10T09:15:00', 'Accettazione', undefined],
    ]);
    expect(result).toMatchObject({ status: 'delivered', current_stage: 'delivered', current_stage_source: 'wording:language',
      last_status_text: 'Consegnato', last_update: null, last_update_local: '2026-03-12T11:05:00', expected_delivery: null, receiver_name: 'DESTINATARIO DI ESEMPIO' });
    expect(viewerText(result)).not.toContain('DESTINATARIO DI ESEMPIO');
    for (const Destinatario of [null, '', {}]) expect(parseInfotecReply(withItem({ Destinatario }), 'ISZZ00000017')).not.toHaveProperty('receiver_name');
    expect(result.events!.every((event) => !event.time && !event.location && !event.point)).toBe(true);
    // The coordinates and the certificate stay out of the result.
    expect(JSON.stringify(result)).not.toMatch(/39\.0|ESEMPIO\.jpg/);
  });

  it('reads a single movement, the date formats a page writes, and a time it does not know as the day alone', () => {
    expect(parseInfotecReply(withMovements(movement('2026-03-14', '10:32:05', 'Consegnato')), 'ISZZ00000017').events)
      .toEqual([{ local_time: '2026-03-14T10:32:05', description: 'Consegnato', stage: 'delivered', stage_source: 'wording:language' }]);
    const clocks = (Data: unknown, Ora: unknown) => parseInfotecReply(withMovements([movement(Data, Ora)]), 'ISZZ00000017').events![0]!.local_time;
    expect(clocks('4/3/2026', '9.05')).toBe('2026-03-04T09:05:00');
    expect(clocks('14-03-2026', 'ND')).toBe('2026-03-14');
    expect(clocks('14.03.2026 10:32', '')).toBe('2026-03-14T10:32:00');
    expect(clocks('2026-03-14T00:00:00', 'nd')).toBe('2026-03-14');
    expect(clocks('2026-03-14T00:00:00', '10:32')).toBe('2026-03-14T10:32:00');
    // A movement without a date is passed over; one dated movement is enough.
    expect(parseInfotecReply(withMovements([movement('', 'nd'), movement('14/03/2026', '10:32')]), 'ISZZ00000017').events).toHaveLength(1);
    // An item code that is not a number, such as the product's name, binds nothing.
    expect(parseInfotecReply(withItem({ CodiceProdotto: 'RACCOMANDATA A/R' }), 'ISZZ00000017').events).toHaveLength(4);
  });

  it('reads 0 as not found, an item without movements as no history, and a refusal or another item as inconclusive', () => {
    expect(() => parseInfotecReply(missing, 'ZZ00000001')).toThrow(expect.objectContaining({ kind: 'not_found' }));
    expect(() => parseInfotecReply(' 0\n', 'ZZ00000001')).toThrow(expect.objectContaining({ kind: 'not_found' }));
    for (const body of [withItem({ ListaMovimenti: null }), withItem({ ListaMovimenti: '' }), withItem({ ListaMovimenti: {} }), withMovements([]), withMovements('')]) {
      expect(() => parseInfotecReply(body, 'ISZZ00000017'), body.slice(0, 60)).toThrow(expect.objectContaining({ name: 'NoHistoryError' }));
    }
    expect(() => parseInfotecReply(JSON.stringify({ error: 'Parametro ID mancante o vuoto' }), 'ISZZ00000017'))
      .toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    expect(() => parseInfotecReply(found, 'ISZZ00000024')).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
  });

  it('reads a web page in place of the reply as a blocked or unavailable tracker, never as not found', () => {
    expect(() => parseInfotecReply('<html><title>Aruba WAF</title><body>Request rejected</body></html>', 'ISZZ00000017'))
      .toThrow(expect.objectContaining({ kind: 'challenge' }));
    expect(() => parseInfotecReply('<!DOCTYPE html><html><body>Errore del server</body></html>', 'ISZZ00000017'))
      .toThrow(expect.objectContaining({ kind: 'transport' }));
  });

  it('refuses replies it cannot read', () => {
    for (const body of ['', 'null', '[]', '{}', JSON.stringify({ PRODOTTO: 'x' }), withItem({ ListaMovimenti: [] }), withMovements(['x']),
      withMovements([movement('14/03/2026', '25:00')]), withMovements([movement('31/02/2026', '10:00')]), withMovements([movement('marzo 14', '10:00')]),
      withMovements([movement('14/03/2026', 'mattina')]), withMovements([movement('', 'nd')])]) {
      expect(() => parseInfotecReply(body, 'ISZZ00000017'), body.slice(0, 80)).toThrow(expect.objectContaining({ kind: 'schema' }));
    }
  });

  it('asks the number without separators as the tracking page does, and reads the HTTP answers it cannot use', async () => {
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async () => new Response(missing, { status: 200 }));
    const tracker = adapter(environment(fetcher));
    await expect(tracker.track({ number: 'zz-0000 0001' })).rejects.toMatchObject({ kind: 'not_found' });
    await expect(tracker.recognize!('ZZ00000001')).resolves.toEqual({ known: false });
    const [url, init] = fetcher.mock.calls[0]!;
    expect(String(url)).toBe(`${LOOKUP}?ID=ZZ00000001`);
    expect(init).toMatchObject({ headers: { Accept: 'application/json' } });
    const answered = vi.fn<typeof fetch>().mockImplementation(async () => new Response(found, { status: 200 }));
    await expect(adapter(environment(answered)).recognize!('ISZZ00000017')).resolves.toMatchObject({ known: true });
    for (const number of ['ZZ-0001', 'ZZ;00000001', 'Z'.repeat(31)]) {
      await expect(tracker.track({ number }), number).rejects.toMatchObject({ kind: 'invalid_input' });
    }
    const answer = (status: number, body = '') => adapter(environment(vi.fn<typeof fetch>().mockResolvedValue(new Response(body, { status }))))
      .track({ number: 'ISZZ00000017' });
    await expect(answer(429)).rejects.toMatchObject({ kind: 'rate_limited' });
    await expect(answer(403, '<html>blocked</html>')).rejects.toMatchObject({ kind: 'challenge' });
    await expect(answer(400, JSON.stringify({ error: 'Parametro ID mancante o vuoto' }))).rejects.toMatchObject({ kind: 'indeterminate' });
    await expect(answer(404)).rejects.toMatchObject({ kind: 'transport' });
  });
});
