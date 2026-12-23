import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { adapter } from './adapter.js';
import { parseTracking } from './parser.js';

const number = '2375184';
const sample = readFileSync(new URL('./fixtures/sample.html', import.meta.url), 'utf8');
const unknown = readFileSync(new URL('./fixtures/unknown.html', import.meta.url), 'utf8');

describe('Interlogistica tracking', () => {
  it('posts one waybill and reads its operations and places', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(new Response(sample));
    const result = await adapter({ trawl: null, browserExecutablePath: null, env: {}, recorder: NOOP_RECORDER, fetcher })
      .track({ number }, {});
    expect(String(fetcher.mock.calls[0]?.[1]?.body)).toBe('edTrackingNumber=2375184');
    expect(result.current_stage).toBe('returned');
    expect(result.events).toHaveLength(7);
    expect(result.events?.[0]).toMatchObject({ local_time: '2022-03-08T15:36:00', location: 'ВАРНА', stage: 'returned' });
    expect(result.events?.[3]?.stage).toBeUndefined();
    // "Returned to the sender" at the branch starts the way back; the row with a name ends it.
    expect(result.events?.map(event => [event.stage, event.return_state])).toEqual([
      ['returned', undefined], ['exception', 'under_way'], ['exception', 'under_way'], [undefined, undefined], ['exception', 'under_way'],
      ['in_transit', undefined], ['out_for_delivery', undefined]]);
  });

  it('reads a return written twice in one second as the return', () => {
    const twice = parseTracking(sample.replace(/(<tr class="trackRow">\s*<td>2022-03-08 15:36:00<\/td>\s*<td>)ВЪРНАТА НА ИЗПРАЩАЧА - [^<]*(<\/td>[\s\S]*?<\/tr>)/,
      (named, start: string, end: string) => `${named}${start}ВЪРНАТА НА ИЗПРАЩАЧА${end}`), number);
    expect(twice.events?.slice(0, 3).map(({ stage }) => stage)).toEqual(['returned', 'returned', 'exception']);
    expect(twice.current_stage).toBe('returned');
  });

  it('reads the delivery, written with and without the name of whoever took it', () => {
    const row = (date: string, operation: string, place: string) => `<tr class="trackRow"><td>${date}</td><td>${operation}</td><td>${place}</td></tr>`;
    const rows = [row('2026-02-10 08:50:15', 'ПРЕДАДЕНА НА КУРИЕР ЗА ДОСТАВКА', 'ВАРНА'), row('2026-02-10 11:03:10', 'ДОСТАВЕНА - ИВАНОВА', 'ВАРНА'),
      row('2026-02-10 11:03:10', 'ДОСТАВЕНА', '')].join('');
    const result = parseTracking(sample.replace(/<tr class="trackRow">[\s\S]*<\/tr>/, rows), number);
    expect(result).toMatchObject({ status: 'delivered', current_stage: 'delivered', current_stage_source: 'carrier_map', signed_by: 'ИВАНОВА' });
    expect(result.events?.map((event) => event.stage)).toEqual(['delivered', 'delivered', 'out_for_delivery']);
  });

  it('requires the waybill result and treats an empty result as a distinct reply', () => {
    expect(() => parseTracking(sample.replace('<b>2375184</b>', '<b>237518</b>'), number))
      .toThrow(expect.objectContaining({ kind: 'schema' }));
    expect(() => parseTracking(unknown, 'S6NOSHIPMENTFIRST')).toThrow(expect.objectContaining({ kind: 'not_found' }));
    expect(() => parseTracking('<title>Just a moment</title>', number)).toThrow(expect.objectContaining({ kind: 'challenge' }));
  });
});
