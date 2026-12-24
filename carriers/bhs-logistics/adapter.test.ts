import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { viewerText } from '../../testing/viewerText.js';
import { adapter, LOOKUP } from './adapter.js';
import { parseBhsReply } from './parser.js';

const fixture = (name: string) => readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8');
const found = fixture('found.json');
const waybill = JSON.parse(found);
const withWaybill = (fields: Record<string, unknown>) => JSON.stringify({ ...waybill, ...fields });
/** The tracker's answer for an unknown number: the captured status line and headers, and an empty body. */
function missing(): Response {
  const [status, ...headers] = fixture('not-found.http').trim().split('\n');
  return new Response(null, { status: Number(status!.split(' ')[1]), headers: headers.map((line) => line.split(/:\s*/, 2) as [string, string]) });
}
const environment = (fetcher: typeof fetch) => ({ fetcher, recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });

describe('BHS Logistics', () => {
  it('reads the latest status as one scan at its instant, with its code and the recipient, and leaves the reference out', () => {
    const result = parseBhsReply(found, ' test 0000000001 ');
    expect(result.events).toEqual([{ time: '2026-03-14T10:32:05.000Z', description: 'Leveret', provider_code: 'LEV' }]);
    expect(result).toMatchObject({ status: 'unknown', last_status_text: 'Leveret', last_update: '2026-03-14T10:32:05.000Z',
      expected_delivery: null, history_truncated: true, receiver_name: 'Example Recipient', unread_estimates: ['unloadDate'] });
    expect(result).not.toHaveProperty('provider_code');
    expect(JSON.stringify(result)).not.toContain('EXAMPLE-REF');
    expect(viewerText(result)).not.toContain('Example Recipient');
    expect(parseBhsReply(withWaybill({ statusText: 'Delivered' }), 'TEST0000000001')).not.toHaveProperty('unread_estimates');
  });

  it('stages the wording by the shared rules, keeps a time without an offset as a wall clock, and a status without a time as a summary', () => {
    expect(parseBhsReply(withWaybill({ statusText: 'Delivered' }), 'TEST0000000001')).toMatchObject({ status: 'delivered', current_stage: 'delivered' });
    const wall = parseBhsReply(withWaybill({ statusDate: '2026-03-14T10:32:05', statusCode: 7 }), 'TEST0000000001');
    expect(wall).toMatchObject({ last_update: null, last_update_local: '2026-03-14T10:32:05' });
    expect(wall.events![0]).toMatchObject({ local_time: '2026-03-14T10:32:05', provider_code: '7' });
    expect(parseBhsReply(withWaybill({ statusDate: null }), 'TEST0000000001'))
      .toMatchObject({ summary_only: true, events: [], last_status_text: 'Leveret', provider_code: 'LEV' });
  });

  it('reads a waybill without a status as no history, and a reply for another waybill as inconclusive', () => {
    // The tracker's layout for a waybill it holds with no status yet.
    expect(() => parseBhsReply(withWaybill({ statusCode: null, statusText: null, statusDate: null }), 'TEST0000000001'))
      .toThrow(expect.objectContaining({ name: 'NoHistoryError' }));
    expect(() => parseBhsReply(found, 'TEST0000000002')).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
  });

  it('refuses replies it cannot read', () => {
    for (const body of ['<html></html>', 'null', '[]', '{"message":"An error has occurred."}', withWaybill({ freightNo: null }),
      withWaybill({ statusText: 5 }), withWaybill({ statusDate: '14.03.2026 10:32' }), withWaybill({ statusDate: '2026-02-30T10:32:05Z' })]) {
      expect(() => parseBhsReply(body, 'TEST0000000001'), body.slice(0, 60)).toThrow(expect.objectContaining({ kind: 'schema' }));
    }
  });

  it('asks for the number as the tracking page does, reads an empty 404 as not found, and another answer as an unavailable tracker', async () => {
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async () => missing());
    const tracker = adapter(environment(fetcher));
    await expect(tracker.track({ number: '9900 000001' })).rejects.toMatchObject({ kind: 'not_found' });
    await expect(tracker.recognize!('9900000001')).resolves.toEqual({ known: false });
    const [url, init] = fetcher.mock.calls[0]!;
    expect(String(url)).toBe(`${LOOKUP}9900000001`);
    expect(init?.method ?? 'GET').toBe('GET');
    const answered = vi.fn<typeof fetch>().mockImplementation(async () => new Response(found, { status: 200 }));
    await expect(adapter(environment(answered)).recognize!('TEST0000000001')).resolves.toMatchObject({ known: true });
    for (const number of ['TEST/0001', 'ABCDEFGH', '123', `1${'0'.repeat(40)}`]) {
      await expect(tracker.track({ number }), number).rejects.toMatchObject({ kind: 'invalid_input' });
    }
    const throttled = vi.fn<typeof fetch>().mockResolvedValue(new Response('', { status: 429 }));
    await expect(adapter(environment(throttled)).track({ number: 'TEST0000000001' })).rejects.toMatchObject({ kind: 'rate_limited' });
    const route = '{"message":"No HTTP resource was found that matches the request URI \'https://n.tntbhstrans.dk/api/tracktrace/\'."}';
    for (const [body, status] of [[route, 404], ['', 410], ['', 403], ['', 302]] as const) {
      const moved = vi.fn<typeof fetch>().mockResolvedValue(new Response(body, { status }));
      await expect(adapter(environment(moved)).track({ number: 'TEST0000000001' }), `${status} ${body}`).rejects.toMatchObject({ kind: 'transport' });
    }
  });
});
