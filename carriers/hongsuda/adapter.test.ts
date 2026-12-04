import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { carrierIdFromName } from '../../core/catalog/hints.js';
import { detectCarrierMatch } from '../../core/detection/index.js';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { adapter, ORIGIN, TENANT } from './adapter.js';

// A made-up number, which the tracker answers with the platform's no-row reply.
const UNKNOWN = 'HSD1234567890';
// The shared synthetic record's number.
const NUMBER = 'GZTEST00000001';
const shared = (name: string) => readFileSync(new URL(`../gzyl/fixtures/${name}`, import.meta.url), 'utf8');
const reply = (body: string) => new Response(body, { headers: { 'Content-Type': 'text/html;charset=UTF-8' } });
const environment = (fetcher: typeof fetch) => ({ fetcher, recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });

describe('HSD Express', () => {
  it('takes the forwarder’s names and claims no shape', () => {
    for (const name of ['HSD Express', 'HongSuDa', 'HongSuDa Logistics', '鸿速达', '鸿速达国际物流', '深圳市鸿速达国际物流有限公司']) {
      expect(carrierIdFromName(name), name).toBe('hongsuda');
    }
    expect(detectCarrierMatch(UNKNOWN).candidates ?? []).not.toContain('hongsuda');
    expect(TENANT.trackOnly).toBe(true);
  });

  it('reads the no-row answer as not found without asking for the page behind the login', async () => {
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async () => reply(shared('no-track.json')));
    await expect(adapter(environment(fetcher)).track({ number: ` ${UNKNOWN.toLowerCase()} ` })).rejects.toMatchObject({ kind: 'not_found' });
    expect(fetcher.mock.calls.map(([url, init]) => [String(url), init?.method])).toEqual([
      [`${ORIGIN}/selectTrack.htm?documentCode=${UNKNOWN}`, 'GET'],
    ]);
    await expect(adapter(environment(fetcher)).recognize!(UNKNOWN)).resolves.toEqual({ known: false });
  });

  it('reads a record in the platform’s layout', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValueOnce(reply(shared('track.json')));
    const result = await adapter(environment(fetcher)).track({ number: NUMBER });
    expect(result).toMatchObject({ destination_country: 'CH', current_stage: 'customs' });
    expect(result.events?.length).toBeGreaterThan(0);
    expect(result.events!.every((event) => event.local_time && event.time === undefined)).toBe(true);
    expect(fetcher).toHaveBeenCalledTimes(1);
  });

  it('sends nothing for a number the tracker cannot be asked for', async () => {
    const fetcher = vi.fn<typeof fetch>();
    for (const number of ['HSD', `${UNKNOWN},${UNKNOWN}`, 'x'.repeat(41)]) {
      await expect(adapter(environment(fetcher)).track({ number }), number).rejects.toMatchObject({ kind: 'invalid_input' });
    }
    expect(fetcher).not.toHaveBeenCalled();
  });
});
