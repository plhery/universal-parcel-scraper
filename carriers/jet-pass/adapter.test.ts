import { describe, expect, it, vi } from 'vitest';
import { carrierIdFromName } from '../../core/catalog/hints.js';
import { detectCarrierMatch } from '../../core/detection/index.js';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { adapter, JetPassTracker, normalizeJetPassNumber, parseJetPassReply } from './adapter.js';

// A made-up number, and the system's answer for a number the firm does not hold, as it gave it.
const UNKNOWN = 'TEST0000000001';
const NOT_FOUND = '[{"location":"抱歉暂无查询记录","time":"2026-12-02 08:47:06","enlocation":null}]';
const row = (time: string, location: string | null, enlocation: string | null = null) => ({ location, time, enlocation });
// A synthetic found reply in the shape the tracking page reads: rows newest first, each a wall clock and its texts.
const FOUND = JSON.stringify([
  row('2026-11-20 08:15:00', '拉各斯-已到达目的港', 'Lagos - arrived at the port of destination'),
  row('2026/11/18 9:05', '广州-空运仓已发货'),
  row('2026-11-17 17:30:12', null, 'Received at the warehouse'),
]);
const reply = (body: string, init: ResponseInit = {}) => new Response(body, { status: 200, headers: { 'Content-Type': 'application/json' }, ...init });
const environment = (fetcher: typeof fetch) => ({ fetcher, recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });

describe('Jet Pass', () => {
  it('takes the firm’s names and claims no shape', () => {
    for (const name of ['Jet Pass Logistics', 'JET PASS LOGISTICS', '佳时迅物流']) expect(carrierIdFromName(name), name).toBe('jet-pass');
    expect(detectCarrierMatch(UNKNOWN).candidates ?? []).not.toContain('jet-pass');
  });

  it('asks the lookup as its tracking page does, and reads the no-record row and an empty list as not found', async () => {
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async () => reply(NOT_FOUND));
    await expect(adapter(environment(fetcher)).track({ number: ` ${UNKNOWN.toLowerCase()} ` })).rejects.toMatchObject({ kind: 'not_found' });
    expect(String(fetcher.mock.calls[0]![0])).toBe(`https://www.jet-pass-logistics.com/cservices/ordertrack?num=${UNKNOWN}`);
    expect(fetcher.mock.calls[0]![1]).toMatchObject({ redirect: 'manual', signal: expect.any(AbortSignal),
      headers: { 'X-Requested-With': 'XMLHttpRequest', Referer: `https://www.jet-pass-logistics.com/cservices/tracking?num=${UNKNOWN}` } });
    expect(fetcher.mock.calls[0]![1]).not.toHaveProperty('body');
    expect(() => parseJetPassReply('[]', UNKNOWN)).toThrow(expect.objectContaining({ kind: 'not_found' }));
    await expect(adapter(environment(fetcher)).recognize!(UNKNOWN)).resolves.toEqual({ known: false });
  });

  it('reads the rows newest first on their wall clocks, in Chinese unless only English is given', () => {
    const result = parseJetPassReply(FOUND, UNKNOWN);
    expect(result).toMatchObject({ last_status_text: '拉各斯-已到达目的港', last_update: null, last_update_local: '2026-11-20T08:15:00',
      expected_delivery: null });
    expect(result.events!.map((event) => [event.local_time, event.description])).toEqual([
      ['2026-11-20T08:15:00', '拉各斯-已到达目的港'],
      ['2026-11-18T09:05:00', '广州-空运仓已发货'],
      ['2026-11-17T17:30:12', 'Received at the warehouse'],
    ]);
    for (const event of result.events!) expect(event).not.toHaveProperty('time');
  });

  it('turns rows that come oldest first around, and drops repeated and empty rows', () => {
    const rows = [row('2026-11-17 17:30:12', '已入库'), row('2026-11-17 17:30:12', '已入库'), row('2026-11-18 09:05:00', null),
      row('2026-11-20 08:15:00', '已签收')];
    const result = parseJetPassReply(JSON.stringify(rows), UNKNOWN);
    expect(result.events!.map((event) => event.description)).toEqual(['已签收', '已入库']);
    expect(result.current_stage).toBe('delivered');
  });

  it('never reads a malformed or challenged reply as not found', () => {
    const read = (body: string) => () => parseJetPassReply(body, UNKNOWN);
    expect(read('{"location":"抱歉暂无查询记录"}')).toThrow(expect.objectContaining({ kind: 'schema' }));
    expect(read(JSON.stringify([row('1763600000000', 'x')]))).toThrow(expect.objectContaining({ kind: 'schema' }));
    expect(read(JSON.stringify([row('2026-02-30 08:15:00', 'x')]))).toThrow(expect.objectContaining({ kind: 'schema' }));
    expect(read(JSON.stringify([row('2026-11-20 08:15:00', null)]))).toThrow(expect.objectContaining({ name: 'NoHistoryError' }));
    expect(read(JSON.stringify(['x']))).toThrow(expect.objectContaining({ kind: 'schema' }));
    expect(read('<html><title>Just a moment...</title></html>')).toThrow(expect.objectContaining({ kind: 'challenge' }));
    expect(read('<html>error</html>')).toThrow(expect.objectContaining({ kind: 'schema' }));
  });

  it('reads any status but 200 as the tracker being unavailable', async () => {
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async () => reply('<html>Not Found</html>', { status: 404 }));
    await expect(new JetPassTracker({ fetcher }).fetch(UNKNOWN, { budgetMs: 5000 })).rejects.toMatchObject({ kind: 'transport' });
  });

  it('sends nothing for a number the lookup cannot be asked for, the empty one included', async () => {
    const fetcher = vi.fn<typeof fetch>();
    for (const number of ['', '   ', 'TEST', `${UNKNOWN},${UNKNOWN}`, '1'.repeat(41), 'ABCDEFG', `${UNKNOWN}&type=x`]) {
      await expect(adapter(environment(fetcher)).track({ number }), number).rejects.toMatchObject({ kind: 'invalid_input' });
    }
    expect(fetcher).not.toHaveBeenCalled();
    expect(normalizeJetPassNumber('jp-1234 56789')).toBe('JP-123456789');
  });
});
