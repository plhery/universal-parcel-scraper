import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { viewerText } from '../../testing/viewerText.js';
import { adapter, LOOKUP } from './adapter.js';
import { parseMaratonReply } from './parser.js';

const fixture = (name: string) => readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8');
const found = fixture('found.html');
const missing = fixture('not-found.html');
/** The found reply with its row's cells replaced. */
const withRow = (cells: readonly string[]) => found.replace(/(<\/tr>\s*<tr>)[\s\S]*?(<\/tr>\s*<\/table>)/, `$1${cells.map((cell) => `<td>${cell}</td>`).join('')}$2`);
const environment = (fetcher: typeof fetch) => ({ fetcher, recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });

describe('Maraton', () => {
  it('reads the milestones newest first at their wall clocks, staged by the status, and the recipient', () => {
    const result = parseMaratonReply(found, ' test 0000000001 ');
    expect(result.events).toEqual([
      { local_time: '2026-03-05T14:20:00', description: 'Doręczenie', stage: 'delivered', stage_source: 'carrier_map' },
      { local_time: '2026-03-05T09:41:00', description: 'Nadanie', stage: 'accepted', stage_source: 'carrier_map' },
    ]);
    expect(result).toMatchObject({ status: 'delivered', current_stage: 'delivered', current_stage_source: 'wording:language',
      last_status_text: 'Doręczona', last_update: null, last_update_local: '2026-03-05T14:20:00', expected_delivery: null,
      receiver_name: 'ODBIORCA PRZYKŁADOWY' });
    expect(viewerText(result)).not.toContain('ODBIORCA');
    expect(parseMaratonReply(withRow(['TEST0000000001', '2026-03-05', '', '', '']), 'TEST0000000001')).not.toHaveProperty('receiver_name');
  });

  it('takes the stage from the newest milestone when the status words none, in either date layout', () => {
    expect(parseMaratonReply(withRow(['TEST0000000001', '05.03.2026 09:41', '0000-00-00 00:00:00', '', 'W realizacji']), 'TEST0000000001'))
      .toMatchObject({ status: 'in_transit', current_stage: 'accepted', current_stage_source: 'carrier_map', last_status_text: 'W realizacji',
        last_update_local: '2026-03-05T09:41:00', events: [{ local_time: '2026-03-05T09:41:00', description: 'Nadanie' }] });
    expect(parseMaratonReply(withRow(['TEST0000000001', '2026-03-05', '', '', '']), 'TEST0000000001'))
      .toMatchObject({ status: 'in_transit', last_status_text: 'Nadanie', last_update_local: '2026-03-05' });
    expect(parseMaratonReply(withRow(['TEST0000000001', '', '', '', 'Doręczona']), 'TEST0000000001'))
      .toMatchObject({ status: 'delivered', summary_only: true, events: [] });
  });

  it('reads the wrong-code row as not found, a reply without the number’s row as inconclusive and an empty row as no history', () => {
    expect(() => parseMaratonReply(missing, 'MAR0000000001')).toThrow(expect.objectContaining({ kind: 'not_found' }));
    expect(() => parseMaratonReply(missing, 'MAR0000000002')).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    expect(() => parseMaratonReply(found.replace(/<table[\s\S]*<\/table>/, '<form><textarea name="paczki"></textarea></form>'), 'TEST0000000001'))
      .toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    expect(() => parseMaratonReply(withRow(['TEST0000000001', '', '', '', '']), 'TEST0000000001')).toThrow(expect.objectContaining({ name: 'NoHistoryError' }));
  });

  it('refuses a browser check and replies it cannot read', () => {
    expect(() => parseMaratonReply('<html><title>Just a moment...</title></html>', 'TEST0000000001')).toThrow(expect.objectContaining({ kind: 'challenge' }));
    for (const body of ['<html></html>', found.replace('<th>Odbiorca</th>', ''), withRow(['TEST0000000001', '2026-03-05 09:41']),
      withRow(['TEST0000000001', '5 marca 2026', '', '', 'Nadana']), withRow(['TEST0000000001', '2026-02-30 09:41', '', '', 'Nadana'])]) {
      expect(() => parseMaratonReply(body, 'TEST0000000001'), body.slice(0, 60)).toThrow(expect.objectContaining({ kind: 'schema' }));
    }
  });

  it('posts the number alone as the form does, and reads a throttle and another HTTP answer apart', async () => {
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async () => new Response(missing, { headers: { 'Content-Type': 'text/html; charset=UTF-8' } }));
    const tracker = adapter(environment(fetcher));
    await expect(tracker.track({ number: 'mar 0000000001' })).rejects.toMatchObject({ kind: 'not_found' });
    await expect(tracker.recognize!('MAR0000000001')).resolves.toEqual({ known: false });
    const [url, init] = fetcher.mock.calls[0]!;
    expect(String(url)).toBe(LOOKUP);
    expect(init).toMatchObject({ method: 'POST' });
    expect(Object.fromEntries(new URLSearchParams(String(init!.body)))).toEqual({ paczki: 'MAR0000000001' });
    const answered = vi.fn<typeof fetch>().mockImplementation(async () => new Response(found, { status: 200 }));
    await expect(adapter(environment(answered)).recognize!('TEST0000000001')).resolves.toMatchObject({ known: true });
    for (const number of ['TEST/0001', 'ABCDEFGH', '12', '1'.repeat(41)]) {
      await expect(tracker.track({ number }), number).rejects.toMatchObject({ kind: 'invalid_input' });
    }
    const throttled = vi.fn<typeof fetch>().mockResolvedValue(new Response('', { status: 429 }));
    await expect(adapter(environment(throttled)).track({ number: 'TEST0000000001' })).rejects.toMatchObject({ kind: 'rate_limited' });
    const moved = vi.fn<typeof fetch>().mockResolvedValue(new Response('', { status: 302, headers: { Location: '/login' } }));
    await expect(adapter(environment(moved)).track({ number: 'TEST0000000001' })).rejects.toMatchObject({ kind: 'transport' });
  });
});
