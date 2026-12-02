import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { carrierIdFromName } from '../../core/catalog/hints.js';
import { detectCarrierMatch, parseTrackingInput } from '../../core/detection/index.js';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { parseHdgjTrack } from '../hdgj/parser.js';
import { parseHualeiTrack } from '../gzyl/hualei.js';
import { adapter, TENANT } from './adapter.js';

// A made-up number, which the tracker answers as unknown.
const UNKNOWN = 'TEST0000000001';
// Bright East International's public sample and its record, which Chitu's tracking page relays from the same server.
const HDGJ_NUMBER = 'HD000000103510YQ';
const hdgj = (name: string): unknown => JSON.parse(readFileSync(new URL(`../hdgj/fixtures/${name}`, import.meta.url), 'utf8'));
const READ_AT = Date.parse('2026-11-25T00:00:00Z');
const shared = (name: string) => readFileSync(new URL(`../gzyl/fixtures/${name}`, import.meta.url), 'utf8');
const reply = (body: string) => new Response(body, { headers: { 'Content-Type': 'text/html;charset=UTF-8' } });
const environment = (fetcher: typeof fetch) => ({ fetcher, recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });
const unknownReplies = () => vi.fn<typeof fetch>().mockResolvedValueOnce(reply(shared('no-track.json')))
  .mockResolvedValueOnce(reply(shared('page-unknown.html').replaceAll('NOTFOUND000001', UNKNOWN)));

describe('Chitu International', () => {
  it('takes the forwarder’s names and claims no shape; a link to the tracker stays Bright East International’s', () => {
    for (const name of ['Chitu International', 'Chitu', '赤兔国际', '义乌赤兔国际物流有限公司']) expect(carrierIdFromName(name), name).toBe('chitu-international');
    expect(detectCarrierMatch(UNKNOWN).candidates ?? []).not.toContain('chitu-international');
    expect(parseTrackingInput(`http://134.175.244.145:8082/trackIndex.htm?documentCode=${UNKNOWN}`))
      .toMatchObject({ trackingNumber: UNKNOWN, carrier: 'hdgj' });
  });

  it('reads a record as Bright East International reads it', () => {
    const own = parseHualeiTrack(hdgj('delivered.json'), HDGJ_NUMBER, TENANT, READ_AT);
    expect(own).toMatchObject({ current_stage: 'delivered', delivery_carrier: 'usps' });
    expect(own).toEqual(parseHdgjTrack(hdgj('delivered.json'), HDGJ_NUMBER, READ_AT));
  });

  it('asks Bright East International’s Hualei tracker over plain HTTP, and settles the interface’s no-row answer with the page', async () => {
    const fetcher = unknownReplies();
    await expect(adapter(environment(fetcher)).track({ number: ` ${UNKNOWN.toLowerCase()} ` })).rejects.toMatchObject({ kind: 'not_found' });
    expect(fetcher.mock.calls.map(([url, init]) => [String(url), init?.method])).toEqual([
      ['http://134.175.244.145:8082/selectTrack.htm?documentCode=TEST0000000001', 'GET'], ['http://134.175.244.145:8082/trackIndex.htm', 'POST'],
    ]);
    await expect(adapter(environment(unknownReplies())).recognize!(UNKNOWN)).resolves.toEqual({ known: false });
  });

  it('sends nothing for a number the tracker cannot be asked for', async () => {
    const fetcher = vi.fn<typeof fetch>();
    for (const number of ['TEST', `${UNKNOWN},${UNKNOWN}`, 'x'.repeat(41)]) {
      await expect(adapter(environment(fetcher)).track({ number }), number).rejects.toMatchObject({ kind: 'invalid_input' });
    }
    expect(fetcher).not.toHaveBeenCalled();
  });
});
