import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { carrierIdFromName } from '../../core/catalog/hints.js';
import { detectCarrierMatch } from '../../core/detection/index.js';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { adapter, ORIGIN, TENANT } from './adapter.js';

// A made-up number, which the relay answers as unknown.
const UNKNOWN = 'HZ2026120399001';
// The shared synthetic record's number.
const NUMBER = 'GZTEST00000001';
const own = (name: string) => readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8');
const shared = (name: string) => readFileSync(new URL(`../gzyl/fixtures/${name}`, import.meta.url), 'utf8');
const reply = (body: string) => new Response(body, { headers: { 'Content-Type': 'application/json; charset=utf-8' } });
const environment = (fetcher: typeof fetch) => ({ fetcher, recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });

describe('HZT International Logistics', () => {
  it('takes the forwarder’s names and claims no shape', () => {
    for (const name of ['HZT', '豪泽通国际物流']) expect(carrierIdFromName(name), name).toBe('hzt');
    expect(detectCarrierMatch(UNKNOWN).candidates ?? []).not.toContain('hzt');
    expect(TENANT.trackOnly).toBe(true);
  });

  it('reads the relay’s no-row answer as not found without asking for a page the relay does not serve', async () => {
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async () => reply(own('not-found.json')));
    await expect(adapter(environment(fetcher)).track({ number: ` ${UNKNOWN.toLowerCase()} ` })).rejects.toMatchObject({ kind: 'not_found' });
    expect(fetcher.mock.calls.map(([url, init]) => [String(url), init?.method])).toEqual([
      [`${ORIGIN}/api/selectTrack?documentCode=${UNKNOWN}`, 'GET'],
    ]);
    await expect(adapter(environment(fetcher)).recognize!(UNKNOWN)).resolves.toEqual({ known: false });
  });

  it('reads a record the relay passes on unchanged', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValueOnce(reply(shared('track.json')));
    const result = await adapter(environment(fetcher)).track({ number: NUMBER });
    expect(result).toMatchObject({ destination_country: 'CH', current_stage: 'customs' });
    expect(result.events?.length).toBeGreaterThan(0);
    expect(fetcher).toHaveBeenCalledTimes(1);
  });

  it('keeps a refusal or an error page apart from a missing waybill', async () => {
    const answer = async (response: () => Response) => adapter(environment(vi.fn<typeof fetch>().mockImplementation(async () => response())))
      .track({ number: UNKNOWN }, { budgetMs: 2000 }).catch((error: unknown) => error);
    expect(await answer(() => reply('[{"ack":"false","message":"系统异常"}]'))).toMatchObject({ kind: 'indeterminate' });
    expect(await answer(() => new Response('<html>404 Not Found</html>', { status: 404 }))).not.toMatchObject({ kind: 'not_found' });
  });

  it('sends nothing for a number the tracker cannot be asked for', async () => {
    const fetcher = vi.fn<typeof fetch>();
    for (const number of ['TEST', `${UNKNOWN},${UNKNOWN}`, 'x'.repeat(41)]) {
      await expect(adapter(environment(fetcher)).track({ number }), number).rejects.toMatchObject({ kind: 'invalid_input' });
    }
    expect(fetcher).not.toHaveBeenCalled();
  });
});
