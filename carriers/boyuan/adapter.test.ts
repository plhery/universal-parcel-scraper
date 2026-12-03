import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { carrierIdFromName } from '../../core/catalog/hints.js';
import { recognitionAskedCarriers } from '../../core/catalog/recognition.js';
import { detectCarrierMatch, parseTrackingInput } from '../../core/detection/index.js';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { adapter, ORIGIN, TENANT } from './adapter.js';

// A made-up number, which the tracker answers as unknown.
const UNKNOWN = 'TEST0000000001';
// A made-up number in the shape the forwarder shares with DHLink.
const SHARED = 'BY19999999999980CN';
// The shared synthetic record's number.
const NUMBER = 'GZTEST00000001';
const shared = (name: string) => readFileSync(new URL(`../gzyl/fixtures/${name}`, import.meta.url), 'utf8');
const reply = (body: string) => new Response(body, { headers: { 'Content-Type': 'text/html;charset=UTF-8' } });
const environment = (fetcher: typeof fetch) => ({ fetcher, recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });

describe('Boyuan Supply Chain', () => {
  it('takes the forwarder’s names and its shape beside DHLink, which alone recognition asks', () => {
    for (const name of ['Boyuan Supply Chain', 'Boyuan', 'Boyuan Logistics', '博远供应链', '博远物流', '广东博远']) {
      expect(carrierIdFromName(name), name).toBe('boyuan');
    }
    expect(detectCarrierMatch(SHARED)).toMatchObject({ carrier: 'unknown', candidates: ['boyuan', 'dhlink'] });
    expect(recognitionAskedCarriers(SHARED)).not.toContain('boyuan');
    expect(parseTrackingInput(`https://tms.boyuangyl.com/trackIndex.htm?documentCode=${SHARED}`))
      .toMatchObject({ trackingNumber: SHARED });
    expect(TENANT.trackOnly).toBe(true);
  });

  it('asks its own Hualei tracker over plain HTTP and reads the no-row answer as not found without the page, which asks for a login', async () => {
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async () => reply(shared('no-track.json')));
    await expect(adapter(environment(fetcher)).track({ number: ` ${UNKNOWN.toLowerCase()} ` })).rejects.toMatchObject({ kind: 'not_found' });
    expect(fetcher.mock.calls.map(([url, init]) => [String(url), init?.method])).toEqual([
      [`${ORIGIN}/selectTrack.htm?documentCode=${UNKNOWN}`, 'GET'],
    ]);
    expect(ORIGIN).toBe('http://tms.boyuangyl.com:8082');
  });

  it('reads a record the platform gives', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValueOnce(reply(shared('track.json')));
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
