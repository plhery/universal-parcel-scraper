import { describe, expect, it, vi } from 'vitest';
import { carrierIdFromName } from '../../core/catalog/hints.js';
import { detectCarrierMatch } from '../../core/detection/index.js';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { adapter, normalizeShexpNumber, parseShexpReply, ShexpTracker } from './adapter.js';

// A made-up number, and the fragment the site answers for a number the firm does not hold, as it gave it.
const UNKNOWN = 'TEST0000000001';
const NOT_FOUND = '<div class="timeline-item">\r\n\r\n    <table border="0">\r\n    \r\n    </table>\r\n</div>\r\n';
const fragment = (rows: [string, string][]) => `<div class="timeline-item"><table border="0">${rows.map(([time, desc]) =>
  `<tr><td class="tracktime">${time}</td><td class="trackdesc">${desc}</td></tr>`).join('')}</table></div>`;
// A synthetic found fragment in the shape the tracking page reads: rows newest first, a time and a description cell.
const FOUND = fragment([
  ['2026-11-20 08:15', 'Out for delivery, LOS ANGELES CA'],
  ['2026/11/18 9:05:00', 'Arrived at the destination airport'],
  ['2026-11-17', '深圳仓 &amp; 已收货'],
]);
const reply = (body: string, init: ResponseInit = {}) => new Response(body, { status: 200, headers: { 'Content-Type': 'text/html' }, ...init });
const environment = (fetcher: typeof fetch) => ({ fetcher, recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });

describe('SHEXP', () => {
  it('takes the firm’s names and claims no shape', () => {
    for (const name of ['SHEXP', '盛和物流']) expect(carrierIdFromName(name), name).toBe('shexp');
    expect(detectCarrierMatch(UNKNOWN).candidates ?? []).not.toContain('shexp');
  });

  it('asks the lookup as its tracking page does, and reads an empty table and a blank reply as not found', async () => {
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async () => reply(NOT_FOUND));
    await expect(adapter(environment(fetcher)).track({ number: ` ${UNKNOWN.toLowerCase()} ` })).rejects.toMatchObject({ kind: 'not_found' });
    expect(String(fetcher.mock.calls[0]![0])).toBe('http://www.singhotexp.com/query/trackinfo.htm');
    expect(fetcher.mock.calls[0]![1]).toMatchObject({ method: 'POST', body: `n=${UNKNOWN}`, redirect: 'manual', signal: expect.any(AbortSignal),
      headers: { 'X-Requested-With': 'XMLHttpRequest', Referer: 'http://www.singhotexp.com/query/track.htm' } });
    expect(() => parseShexpReply('  \r\n', UNKNOWN)).toThrow(expect.objectContaining({ kind: 'not_found' }));
    await expect(adapter(environment(fetcher)).recognize!(UNKNOWN)).resolves.toEqual({ known: false });
  });

  it('reads the rows newest first on their wall clocks or days', () => {
    const result = parseShexpReply(FOUND, UNKNOWN);
    expect(result).toMatchObject({ last_status_text: 'Out for delivery, LOS ANGELES CA', last_update: null,
      last_update_local: '2026-11-20T08:15:00', expected_delivery: null, current_stage: 'out_for_delivery' });
    expect(result.events!.map((event) => [event.local_time, event.description])).toEqual([
      ['2026-11-20T08:15:00', 'Out for delivery, LOS ANGELES CA'],
      ['2026-11-18T09:05:00', 'Arrived at the destination airport'],
      ['2026-11-17', '深圳仓 & 已收货'],
    ]);
    for (const event of result.events!) expect(event).not.toHaveProperty('time');
  });

  it('turns rows that come oldest first around, and drops repeated and empty rows', () => {
    const result = parseShexpReply(fragment([['2026-11-17 17:30', 'Received'], ['2026-11-17 17:30', 'Received'], ['2026-11-18 09:05', ' '],
      ['2026-11-20 08:15', 'Delivered']]), UNKNOWN);
    expect(result.events!.map((event) => event.description)).toEqual(['Delivered', 'Received']);
    expect(result.current_stage).toBe('delivered');
  });

  it('never reads a page, a malformed row or a challenge as not found', () => {
    const read = (body: string) => () => parseShexpReply(body, UNKNOWN);
    expect(read('<div class="timeline-item"><table><tr><td>2026-11-20 08:15</td><td>x</td></tr></table></div>'))
      .toThrow(expect.objectContaining({ kind: 'schema' }));
    expect(read(fragment([['20/11/2026 08:15', 'x']]))).toThrow(expect.objectContaining({ kind: 'schema' }));
    expect(read(fragment([['2026-02-30 08:15', 'x']]))).toThrow(expect.objectContaining({ kind: 'schema' }));
    expect(read(fragment([['2026-11-20 08:15', '']]))).toThrow(expect.objectContaining({ name: 'NoHistoryError' }));
    expect(read('<html><body><div class="timeline-item"></div></body></html>')).toThrow(expect.objectContaining({ kind: 'schema' }));
    expect(read('error')).toThrow(expect.objectContaining({ kind: 'schema' }));
    expect(read('<html><title>Just a moment...</title></html>')).toThrow(expect.objectContaining({ kind: 'challenge' }));
  });

  it('reads any status but 200 as the tracker being unavailable', async () => {
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async () => reply('<html>Not Found</html>', { status: 404 }));
    await expect(new ShexpTracker({ fetcher }).fetch(UNKNOWN, { budgetMs: 5000 })).rejects.toMatchObject({ kind: 'transport' });
  });

  it('sends nothing for a number the lookup cannot be asked for', async () => {
    const fetcher = vi.fn<typeof fetch>();
    for (const number of ['', '   ', 'TEST', `${UNKNOWN},${UNKNOWN}`, '1'.repeat(41), 'ABCDEFG', `${UNKNOWN}&n=x`]) {
      await expect(adapter(environment(fetcher)).track({ number }), number).rejects.toMatchObject({ kind: 'invalid_input' });
    }
    expect(fetcher).not.toHaveBeenCalled();
    expect(normalizeShexpNumber('sh 123 456 789')).toBe('SH123456789');
  });
});
