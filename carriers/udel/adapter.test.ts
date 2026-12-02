import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { carrierIdFromName } from '../../core/catalog/hints.js';
import { detectCarrierMatch } from '../../core/detection/index.js';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { adapter, LOOKUP } from './adapter.js';
import { parseUdelReply } from './parser.js';

const fixture = (name: string) => readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8');
const found = fixture('found.json');
const missing = fixture('not-found.json');
const withEvents = (events: unknown) => JSON.stringify({ ...JSON.parse(found), data: { events } });
const environment = (fetcher: typeof fetch) => ({ fetcher, recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });

describe('U-DEL', () => {
  it('takes the firm’s names and claims no shape', () => {
    for (const name of ['U-DEL', 'Udel', '优递']) expect(carrierIdFromName(name), name).toBe('udel');
    expect(detectCarrierMatch('UD0000000017GB').candidates).not.toContain('udel');
  });

  it('reads the events newest first, as instants where an offset is stated and wall clocks otherwise', () => {
    const result = parseUdelReply(found, ' ud0000000017gb ');
    expect(result.events?.map(({ time, local_time, description }) => [time ?? local_time, description])).toEqual([
      ['2026-11-25T09:30:00Z', 'Out for delivery'],
      ['2026-11-24T18:05:00Z', 'Arrived at the delivery depot'],
      ['2026-11-24T08:00:00', 'Received at the UK hub'],
    ]);
    expect(result).toMatchObject({ status: 'out_for_delivery', last_status_text: 'Out for delivery', last_update: '2026-11-25T09:30:00Z' });
    const delivered = parseUdelReply(withEvents([{ time_iso: '2026-11-25T14:00:00+00:00', description: 'Delivered' }]), 'UD0000000017GB');
    expect(delivered).toMatchObject({ status: 'delivered', delivered_at: '2026-11-25T14:00:00Z' });
  });

  it('reads an empty reply as not found, a refusal as inconclusive and events without words as no history', () => {
    expect(() => parseUdelReply(missing, 'TEST0000000001')).toThrow(expect.objectContaining({ kind: 'not_found' }));
    expect(() => parseUdelReply(withEvents([]), 'TEST0000000001')).toThrow(expect.objectContaining({ kind: 'not_found' }));
    expect(() => parseUdelReply(JSON.stringify({ code: 500, msg: '系统繁忙' , data: null }), 'TEST0000000001'))
      .toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    expect(() => parseUdelReply(withEvents([{ time_iso: '2026-11-20T10:00:00Z', description: '' }]), 'UD0000000017GB'))
      .toThrow(expect.objectContaining({ name: 'NoHistoryError' }));
  });

  it('refuses a browser check and replies it cannot read', () => {
    expect(() => parseUdelReply('<html><title>Just a moment...</title></html>', 'UD0000000017GB')).toThrow(expect.objectContaining({ kind: 'challenge' }));
    for (const body of ['<html></html>', '{}', JSON.stringify({ code: 0, data: [] }), withEvents({}),
      withEvents([{ time_iso: '25/11/2026', description: 'x' }]), withEvents(['x'])]) {
      expect(() => parseUdelReply(body, 'UD0000000017GB'), body.slice(0, 60)).toThrow(expect.objectContaining({ kind: 'schema' }));
    }
  });

  it('asks for the number as the tracking page does, and treats another HTTP answer as an unavailable tracker', async () => {
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async () => new Response(missing, { headers: { 'Content-Type': 'application/json' } }));
    const tracker = adapter(environment(fetcher));
    await expect(tracker.track({ number: 'TEST0000000001' })).rejects.toMatchObject({ kind: 'not_found' });
    await expect(tracker.recognize!('TEST0000000001')).resolves.toEqual({ known: false });
    expect(String(fetcher.mock.calls[0]![0])).toBe(`${LOOKUP}?number=TEST0000000001`);
    const moved = vi.fn<typeof fetch>().mockResolvedValue(new Response('', { status: 302, headers: { Location: '/login' } }));
    await expect(adapter(environment(moved)).track({ number: 'UD0000000017GB' })).rejects.toMatchObject({ kind: 'transport' });
  });
});
