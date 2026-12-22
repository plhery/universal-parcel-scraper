import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { adapter, RELAY, TENANT } from './adapter.js';

// A made-up number, which the tracker answers as unknown.
const UNKNOWN = 'CZ0000000001';
// The shared synthetic record's number.
const NUMBER = 'GZTEST00000001';
const own = (name: string) => readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8');
const shared = (name: string) => readFileSync(new URL(`../gzyl/fixtures/${name}`, import.meta.url), 'utf8');
const reply = (body: string, init: ResponseInit = {}) => new Response(body, { ...init, headers: { 'Content-Type': 'text/html;charset=UTF-8' } });
const environment = (fetcher: typeof fetch) => ({ fetcher, recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });

describe('CZL Express', () => {
  it('posts the number to the relay its tracker asks, as the page sends it, and reads the no-row answer as not found', async () => {
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async () => reply(own('not-found.json')));
    const tracker = adapter(environment(fetcher));
    await expect(tracker.track({ number: ` ${UNKNOWN.toLowerCase()} ` })).rejects.toMatchObject({ kind: 'not_found' });
    await expect(tracker.recognize!(UNKNOWN)).resolves.toEqual({ known: false });
    expect(fetcher.mock.calls.map(([url, init]) => [String(url), init?.method, init?.body])).toEqual([
      [RELAY, 'POST', `documentCode=${UNKNOWN}%0D%0A`], [RELAY, 'POST', `documentCode=${UNKNOWN}%0D%0A`],
    ]);
    expect(fetcher.mock.calls[0]![1]).toMatchObject({ redirect: 'manual', signal: expect.any(AbortSignal),
      headers: expect.objectContaining({ 'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8' }) });
    expect(TENANT).toMatchObject({ trackOnly: true, wallClocks: true });
  });

  it('reads a record in the platform’s layout', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValueOnce(reply(shared('track.json')));
    const result = await adapter(environment(fetcher)).track({ number: NUMBER });
    expect(result).toMatchObject({ destination_country: 'CH', current_stage: 'customs' });
    expect(result.events!.length).toBeGreaterThan(0);
    expect(result).toMatchObject({ receiver_name: 'Synthetic Recipient', receiver_address: '1 Example Street, 0000' });
    expect(fetcher).toHaveBeenCalledTimes(1);
  });

  it('keeps refusals, a missing parameter, block pages and redirects apart from a missing parcel', async () => {
    const answer = async (response: () => Response) => adapter(environment(vi.fn<typeof fetch>().mockImplementation(async () => response())))
      .track({ number: UNKNOWN }, { budgetMs: 2000 }).catch((error: unknown) => error);
    expect(await answer(() => reply('', { status: 429 }))).toMatchObject({ kind: 'rate_limited' });
    expect(await answer(() => reply('{"code":400,"data":null,"msg":"缺少必要参数: documentCode"}'))).toMatchObject({ kind: 'schema' });
    expect(await answer(() => reply('<html><title>Just a moment</title></html>'))).toMatchObject({ kind: 'challenge' });
    expect(await answer(() => new Response(null, { status: 302, headers: { Location: 'https://exp.czl.net/track' } }))).toMatchObject({ kind: 'transport' });
    expect(await answer(() => reply('[{"ack":"false","message":"系统繁忙"}]'))).toMatchObject({ kind: 'indeterminate' });
  });

  it('sends nothing for a number the tracker cannot be asked for', async () => {
    const fetcher = vi.fn<typeof fetch>();
    for (const number of ['CZ01', `${UNKNOWN},${UNKNOWN}`, 'x'.repeat(41)]) {
      await expect(adapter(environment(fetcher)).track({ number }), number).rejects.toMatchObject({ kind: 'invalid_input' });
    }
    expect(fetcher).not.toHaveBeenCalled();
  });
});
