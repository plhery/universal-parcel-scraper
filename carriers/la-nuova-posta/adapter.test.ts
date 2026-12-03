import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { adapter, LOOKUP } from './adapter.js';
import { parseLnpReply } from './parser.js';

const fixture = (name: string) => readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8');
const found = fixture('found.json');
const missing = fixture('not-found.json');
const reply = JSON.parse(found) as [string, string, { tracking: unknown[][] }, string, string];
const NUMBER = '1006240000123';
const withReply = (changes: Partial<Record<0 | 1 | 2 | 3 | 4, unknown>>) => JSON.stringify(Object.assign([...reply], changes));
const withRows = (rows: unknown) => withReply({ 2: { tracking: rows } });
const environment = (fetcher: typeof fetch) => ({ fetcher, recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });

describe('La Nuova Posta', () => {
  it('reads the scans newest first at their wall clocks, once each, and the office holding the item', () => {
    const result = parseLnpReply(found, ' 100 624 0000123 ');
    expect(result.events!.map(({ local_time, location, description, stage }) => [local_time, location, description, stage])).toEqual([
      ['2026-03-04T11:05:00', 'GENOVA', 'Destinatario assente, avviso di giacenza lasciato in cassetta', 'failed_attempt'],
      ['2026-03-04T08:30:00', 'GENOVA', 'In consegna', 'out_for_delivery'],
      ['2026-03-03T07:40:00', 'CAGLIARI', 'In lavorazione presso il centro di smistamento', undefined],
      ['2026-03-02T09:14:00', 'CAGLIARI', 'Presa in carico', 'accepted'],
    ]);
    expect(result).toMatchObject({ status: 'exception', current_stage: 'failed_attempt', current_stage_source: 'wording:language',
      last_status_text: 'Destinatario assente, avviso di giacenza lasciato in cassetta', last_update: null,
      last_update_local: '2026-03-04T11:05:00', expected_delivery: null,
      pickup_point: 'LNP/624 - AGENZIA DI GENOVA\nVIA CAMILLO FINOCCHIARO APRILE, 15/R - 16129 GENOVA' });
    expect(result.events!.every((event) => !event.time)).toBe(true);
    expect(result).not.toHaveProperty('delivery_carrier');
  });

  it('takes the stage from a status that names one, and leaves a status that names none to the scans', () => {
    expect(parseLnpReply(withReply({ 3: 'Consegnata', 4: '' }), NUMBER)).toMatchObject({ status: 'delivered', current_stage: 'delivered',
      current_stage_source: 'wording:language' });
    expect(parseLnpReply(withReply({ 3: 'In transito' }), NUMBER)).toMatchObject({ current_stage: 'failed_attempt' });
    const unlisted = parseLnpReply(withReply({ 3: null, 4: '9999' }), NUMBER);
    expect(unlisted).toMatchObject({ current_stage: 'failed_attempt' });
    expect(unlisted).not.toHaveProperty('pickup_point');
    const keyed = parseLnpReply(withRows({ a: ['2026-03-02 09:14', 'Presa in carico', ''] }), NUMBER);
    expect(keyed.events).toEqual([{ local_time: '2026-03-02T09:14:00', description: 'Presa in carico', stage: 'accepted', stage_source: 'wording:language' }]);
  });

  it('names the courier that delivers the item when the catalog knows it and its rules take the number', () => {
    const rows = (courier: string[]) => withRows([...reply[2].tracking, ['2026-03-05 10:00:00', 'Affidata al corriere', 'GENOVA', '605', ...courier]]);
    expect(parseLnpReply(rows(['BRT', '058020001234567', 'https://www.brt.it/']), NUMBER)).toMatchObject({
      delivery_carrier: 'brt', delivery_tracking_number: '058020001234567' });
    for (const courier of [['BRT', '', ''], ['Corriere locale', '058020001234567', ''], ['UPS', '058020001234567', '']]) {
      expect(parseLnpReply(rows(courier), NUMBER), courier.join()).not.toHaveProperty('delivery_carrier');
    }
    const listed = JSON.stringify(['OK', 'Raccomandata', { tracking: [['2026-03-05 10:00:00', '', 'GENOVA', '605', 'BRT', '058020001234567', '']] }, '', '']);
    expect(() => parseLnpReply(listed, NUMBER)).toThrow(expect.objectContaining({ name: 'NoHistoryError',
      deliveryCarrier: 'brt', deliveryTrackingNumber: '058020001234567' }));
  });

  it('reads E9 as not found, the shape codes as invalid input, another code as inconclusive and no scans as no history', () => {
    expect(() => parseLnpReply(missing, NUMBER)).toThrow(expect.objectContaining({ kind: 'not_found' }));
    for (const code of ['E1', 'E3', 'E4']) {
      expect(() => parseLnpReply(JSON.stringify([code, 'Tracking errato']), NUMBER), code).toThrow(expect.objectContaining({ kind: 'invalid_input' }));
    }
    expect(() => parseLnpReply(JSON.stringify(['E7', 'Errore']), NUMBER)).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    expect(() => parseLnpReply(withRows([]), NUMBER)).toThrow(expect.objectContaining({ name: 'NoHistoryError' }));
    expect(() => parseLnpReply(withRows([['2026-03-02 09:14:00', '', 'CAGLIARI']]), NUMBER)).toThrow(expect.objectContaining({ name: 'NoHistoryError' }));
  });

  it('refuses replies it cannot read', () => {
    for (const body of ['<html></html>', '{}', '[]', '[1]', withReply({ 2: null }), withRows('none'), withRows(['x']), withRows([['2026-03-02 09:14:00', 'x']]),
      withRows([['04/03/2026 10:00', 'x', '']]), withRows([['2026-02-30 10:00:00', 'x', '']]), withReply({ 3: 4 })]) {
      expect(() => parseLnpReply(body, NUMBER), body.slice(0, 60)).toThrow(expect.objectContaining({ kind: 'schema' }));
    }
  });

  it('posts the number as the tracking page does, refuses shapes the tracker cannot issue, and reads HTTP failures apart', async () => {
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async () => new Response(missing, { status: 200 }));
    const tracker = adapter(environment(fetcher));
    await expect(tracker.track({ number: '100 001 0000001' })).rejects.toMatchObject({ kind: 'not_found' });
    await expect(tracker.recognize!('1000010000001')).resolves.toEqual({ known: false });
    const [url, init] = fetcher.mock.calls[0]!;
    expect(String(url)).toBe(LOOKUP);
    expect(init).toMatchObject({ method: 'POST' });
    expect([...(init!.body as FormData).entries()]).toEqual([['trackingcode', '1000010000001']]);
    const answered = vi.fn<typeof fetch>().mockImplementation(async () => new Response(found, { status: 200 }));
    await expect(adapter(environment(answered)).recognize!(NUMBER)).resolves.toMatchObject({ known: true });
    fetcher.mockClear();
    // Not thirteen digits, a product the tracker does not issue (1x, 5x, 8x), and a zero office part.
    for (const number of ['100624000012', '10062400001234', '1106240000123', '5006240000123', '8006240000123', '1000000000123', 'RR123456785IT']) {
      await expect(tracker.track({ number }), number).rejects.toMatchObject({ kind: 'invalid_input' });
    }
    expect(fetcher).not.toHaveBeenCalled();
    const throttled = vi.fn<typeof fetch>().mockResolvedValue(new Response('', { status: 429 }));
    await expect(adapter(environment(throttled)).track({ number: NUMBER })).rejects.toMatchObject({ kind: 'rate_limited' });
    for (const status of [302, 404]) {
      const moved = vi.fn<typeof fetch>().mockResolvedValue(new Response('', { status }));
      await expect(adapter(environment(moved)).track({ number: NUMBER }), String(status)).rejects.toMatchObject({ kind: 'transport' });
    }
  });
});
