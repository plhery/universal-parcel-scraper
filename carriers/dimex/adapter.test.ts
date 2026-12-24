import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { viewerText } from '../../testing/viewerText.js';
import { adapter, LOOKUP } from './adapter.js';
import { parseDimexReply } from './parser.js';

const fixture = (name: string) => readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8');
const found = fixture('found.json');
const missing = fixture('not-found.json');
const empty = fixture('no-history.json');
const reply = JSON.parse(found);
const withReply = (fields: Record<string, unknown>) => JSON.stringify({ ...reply, ...fields });
const withRow = (fields: Record<string, unknown>) => withReply({ history: [{ ...reply.history[1], ...fields }] });
const environment = (fetcher: typeof fetch) => ({ fetcher, recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });

describe('DIMEX', () => {
  it('reads the route newest first at its wall clocks, staged by DIMEX wording', () => {
    const result = parseDimexReply(found, ' 0000-0002 ');
    expect(result.events!.map(({ local_time, description, stage }) => [local_time, description, stage])).toEqual([
      ['2026-03-06T11:35:00', 'Отправление доставлено', 'delivered'],
      ['2026-03-05T08:10:00', 'Отправление прибыло в пункт транзита', 'in_transit'],
      ['2026-03-04T18:20:00', 'Отправление покинуло пункт транзита', 'in_transit'],
      ['2026-03-03T09:05:00', 'Отправление прибыло в пункт транзита', 'in_transit'],
      ['2026-03-02T21:40:00', 'Отправление покинуло пункт отправки', 'in_transit'],
      ['2026-03-02', 'Прием, подготовка к отправке', 'accepted'],
    ]);
    expect(result).toMatchObject({ status: 'delivered', current_stage: 'delivered', current_stage_source: 'carrier_map',
      last_status_text: 'Отправление доставлено', last_update: null, last_update_local: '2026-03-06T11:35:00', expected_delivery: null });
    expect(result.events!.every((event) => !event.time && !event.location)).toBe(true);
    expect(result).toMatchObject({ receiver_address: 'Казань', signed_by: 'Иванов' });
    expect(viewerText(result)).not.toMatch(/Иванов|Казань/);
    expect(JSON.stringify(result)).not.toContain('Ростов');
  });

  it('reads the last row\'s note as the signer of a delivery alone', () => {
    const last = (fields: Record<string, unknown>) => parseDimexReply(withReply({ history: [...reply.history.slice(0, -1), { ...reply.history.at(-1), ...fields }] }), '00000002');
    // Why an item was not delivered, or a name before the delivery.
    expect(last({ state: 'Отправление прибыло в пункт транзита' })).not.toHaveProperty('signed_by');
    expect(last({ state: 'Не доставлено', fio: 'Нет на месте' })).not.toHaveProperty('signed_by');
    for (const fio of ['', '-', null, 7]) expect(last({ fio }), String(fio)).not.toHaveProperty('signed_by');
    for (const to of ['', null, '-']) expect(parseDimexReply(withReply({ to }), '00000002'), String(to)).not.toHaveProperty('receiver_address');
  });

  it('reads dates written in full or ISO, and leaves a wording it does not know unstaged', () => {
    expect(parseDimexReply(withRow({ date: '05.03.2026', time: '08:10:30' }), '00000002').events![0]!.local_time).toBe('2026-03-05T08:10:30');
    expect(parseDimexReply(withRow({ date: '2026-03-05', time: '' }), '00000002').events![0]!.local_time).toBe('2026-03-05');
    const unknown = parseDimexReply(withRow({ state: 'Груз на складе' }), '00000002');
    expect(unknown).toMatchObject({ status: 'unknown', last_status_text: 'Груз на складе' });
    expect(unknown.events![0]).not.toHaveProperty('stage');
  });

  it('reads the tracker\'s errors as not found or no history, and another waybill or error as inconclusive', () => {
    expect(() => parseDimexReply(missing, '00000001')).toThrow(expect.objectContaining({ kind: 'not_found' }));
    expect(() => parseDimexReply(missing, '00000003')).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    expect(() => parseDimexReply(empty, '44925154')).toThrow(expect.objectContaining({ name: 'NoHistoryError' }));
    expect(() => parseDimexReply(withReply({ history: [] }), '00000002')).toThrow(expect.objectContaining({ name: 'NoHistoryError' }));
    expect(() => parseDimexReply(withReply({ error: 'Сервис временно недоступен' }), '00000002')).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    expect(() => parseDimexReply('', '00000002')).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
  });

  it('refuses replies it cannot read, and a browser check as a challenge', () => {
    for (const body of ['<html></html>', '[]', JSON.stringify({ error: null }), withReply({ num: 2 }), withReply({ error: {} }),
      withReply({ history: {} }), withReply({ history: ['x'] }), withRow({ date: '30.02.26' }), withRow({ date: '2026/03/05' }),
      withRow({ time: '24:10' }), withRow({ time: 'утро' })]) {
      expect(() => parseDimexReply(body, '00000002'), body.slice(0, 60)).toThrow(expect.objectContaining({ kind: 'schema' }));
    }
    expect(() => parseDimexReply('<html><title>Just a moment...</title></html>', '00000002')).toThrow(expect.objectContaining({ kind: 'challenge' }));
  });

  it('asks the waybill as the tracking page does, and treats another HTTP answer as an unavailable tracker', async () => {
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async () => new Response(missing, { status: 200 }));
    const tracker = adapter(environment(fetcher));
    await expect(tracker.track({ number: '0000 0001' })).rejects.toMatchObject({ kind: 'not_found' });
    await expect(tracker.recognize!('00000001')).resolves.toEqual({ known: false });
    const [url, init] = fetcher.mock.calls[0]!;
    expect(String(url)).toBe(`${LOOKUP}00000001?no_tmpl=rus&nomer=00000001`);
    expect(init).toMatchObject({ method: 'GET' });
    const answered = vi.fn<typeof fetch>().mockImplementation(async () => new Response(found, { status: 200 }));
    await expect(adapter(environment(answered)).recognize!('00000002')).resolves.toMatchObject({ known: true });
    for (const number of ['0000;0001', 'ABCDEFGH', '1234']) {
      await expect(tracker.track({ number }), number).rejects.toMatchObject({ kind: 'invalid_input' });
    }
    const throttled = vi.fn<typeof fetch>().mockResolvedValue(new Response('', { status: 429 }));
    await expect(adapter(environment(throttled)).track({ number: '00000002' })).rejects.toMatchObject({ kind: 'rate_limited' });
    const moved = vi.fn<typeof fetch>().mockResolvedValue(new Response('', { status: 302, headers: { Location: 'https://www.dimex.ws/' } }));
    await expect(adapter(environment(moved)).track({ number: '00000002' })).rejects.toMatchObject({ kind: 'transport' });
  });
});
