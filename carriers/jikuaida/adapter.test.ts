import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { carrierIdFromName } from '../../core/catalog/hints.js';
import { parseTrackingInput } from '../../core/detection/index.js';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { adapter, ORIGIN, TENANT } from './adapter.js';

// The made-up number the relay's empty answer echoes.
const UNKNOWN = 'TEST0000000001';
// The shared synthetic record's number.
const NUMBER = 'GZTEST00000001';
const fixture = (path: string) => readFileSync(new URL(path, import.meta.url), 'utf8');
const reply = (body: string) => new Response(body, { headers: { 'Content-Type': 'text/html;charset=UTF-8' } });
const environment = (fetcher: typeof fetch) => ({ fetcher, recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });

describe('Jikuaida Logistics', () => {
  it('takes the firm’s names and its tracking page’s links', () => {
    for (const name of ['Jikuaida Logistics', '吉快达物流', '吉快达']) expect(carrierIdFromName(name), name).toBe('jikuaida');
    expect(parseTrackingInput(`https://www.jikuaida.com/track.html?nums=${UNKNOWN}`)).toMatchObject({ trackingNumber: UNKNOWN });
    expect(TENANT.trackOnly).toBe(true);
  });

  it('asks the site’s relay of its Hualei tracker and reads the record that only echoes the number as not found', async () => {
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async () => reply(fixture('./fixtures/no-record.json')));
    await expect(adapter(environment(fetcher)).track({ number: ` ${UNKNOWN.toLowerCase()} ` })).rejects.toMatchObject({ kind: 'not_found' });
    expect(fetcher.mock.calls.map(([url, init]) => [String(url), init?.method])).toEqual([
      [`${ORIGIN}/selectTrack?documentCode=${UNKNOWN}`, 'GET'],
    ]);
  });

  it('reads the platform’s no-row answer as not found too', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValueOnce(reply(fixture('../gzyl/fixtures/no-track.json')));
    await expect(adapter(environment(fetcher)).track({ number: UNKNOWN })).rejects.toMatchObject({ kind: 'not_found' });
    expect(fetcher).toHaveBeenCalledTimes(1);
  });

  it('reads a record the platform gives', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValueOnce(reply(fixture('../gzyl/fixtures/track.json')));
    const result = await adapter(environment(fetcher)).track({ number: NUMBER });
    expect(result).toMatchObject({ destination_country: 'CH', current_stage: 'customs' });
    expect(result.events?.length).toBeGreaterThan(0);
    expect(fetcher).toHaveBeenCalledTimes(1);
  });

  it('sends nothing for a number the tracker cannot be asked for', async () => {
    const fetcher = vi.fn<typeof fetch>();
    for (const number of ['TEST', `${UNKNOWN},${UNKNOWN}`, 'x'.repeat(41)]) {
      await expect(adapter(environment(fetcher)).track({ number }), number).rejects.toMatchObject({ kind: 'invalid_input' });
    }
    expect(fetcher).not.toHaveBeenCalled();
  });
});
