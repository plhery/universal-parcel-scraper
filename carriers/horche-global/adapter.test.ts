import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { detectCarrierMatch } from '../../core/detection/index.js';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { JetspeedTracker } from '../jetspeed/adapter.js';
import { parseJetspeedPage } from '../jetspeed/parser.js';
import { adapter } from './adapter.js';
import { HORCHE_GLOBAL } from './parser.js';

// The synthetic sample in numbers.json, which `track.html` answers, and the site's own example, which it does not know.
const NUMBER = 'HRC000000000199';
const UNKNOWN = 'HRC000000000000';
const own = (name: string) => readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8');
const reply = (body: string, status = 200) => new Response(body, { status, headers: { 'Content-Type': 'text/html; charset=utf-8' } });
const environment = (fetcher: typeof fetch) => ({ fetcher, recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });

describe('Horche Global tracking adapter', () => {
  it('names Horche Global for HRC and twelve digits, and for no other length', () => {
    expect(detectCarrierMatch(NUMBER)).toMatchObject({ carrier: 'horche-global', confidence: 'high', candidates: ['horche-global'] });
    for (const other of [NUMBER.slice(0, -1), `${NUMBER}0`, `HRD${NUMBER.slice(3)}`]) {
      expect(detectCarrierMatch(other).candidates).not.toContain('horche-global');
    }
  });

  it('reads its tracker’s page for the whole number, every row on the tracker’s clock in Hong Kong', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(reply(own('track.html')));
    const result = await new JetspeedTracker({ fetcher, recorder: NOOP_RECORDER, site: HORCHE_GLOBAL }).fetch(NUMBER.toLowerCase());
    expect(String(fetcher.mock.calls[0]![0])).toBe(`https://www.horche-global.com/search_kuai_di/search/orderid/${NUMBER}`);
    expect(new Headers(fetcher.mock.calls[0]![1]?.headers).get('Accept-Language')).toBe('zh-CN,zh;q=0.9,en;q=0.8');
    expect(result).toMatchObject({
      status: 'in_transit', current_stage: 'in_transit', current_stage_source: 'carrier_map', last_update: '2026-05-13T17:38:40+08:00',
      last_status_text: 'Move to the next lower-level branch office', last_update_local: '2026-05-13T17:38:40',
    });
    expect(result.events).toHaveLength(21);
    expect(result.events?.every((event) => event.time === `${event.local_time}+08:00` && event.time_zone === 'Asia/Hong_Kong'
      && event.time_zone_basis === 'carrier' && event.stage_source === 'carrier_map')).toBe(true);
    expect(result.events?.at(-1)).toEqual({
      time: '2026-05-02T09:15:00+08:00', local_time: '2026-05-02T09:15:00', time_zone: 'Asia/Hong_Kong', time_zone_basis: 'carrier',
      description: '[HONGKONG CHN] The order information has been sent', location: 'HONGKONG CHN', stage: 'registered', stage_source: 'carrier_map',
    });
    expect(result.events?.at(-2)).toMatchObject({ stage: 'accepted', location: 'HONGKONG CHN' });
    // The import's inspection and clearance, then the destination's warehouse by its country's code.
    expect(result.events?.filter((event) => event.stage === 'customs')).toHaveLength(4);
    expect(result.events?.[1]).toMatchObject({ description: 'Arrived at [FR] warehouse, Sorting in progress', location: 'FR', stage: 'in_transit' });
    expect(result.destination_country).toBe('FR');
  });

  it('settles the site’s no-order page as not found, and recognition with it', async () => {
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async () => reply(own('unknown.html')));
    await expect(adapter(environment(fetcher)).track({ number: UNKNOWN })).rejects.toMatchObject({ kind: 'not_found', provider: 'horche-global' });
    await expect(adapter(environment(fetcher)).recognize!(UNKNOWN)).resolves.toEqual({ known: false });
    const known = vi.fn<typeof fetch>().mockResolvedValue(reply(own('track.html')));
    await expect(adapter(environment(known)).recognize!(NUMBER)).resolves.toMatchObject({ known: true, lastActivityAt: '2026-05-13T09:38:40.000Z' });
  });

  it('never takes another number’s page, and reads a refusal as Horche Global’s challenge', async () => {
    expect(() => parseJetspeedPage(own('track.html'), UNKNOWN, HORCHE_GLOBAL)).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    const refused = vi.fn<typeof fetch>().mockImplementation(async () => reply('Forbidden', 403));
    await expect(adapter(environment(refused)).track({ number: NUMBER })).rejects.toMatchObject({ kind: 'challenge', provider: 'horche-global' });
    expect(adapter(environment(refused)).id).toBe('horche-global');
  });
});
