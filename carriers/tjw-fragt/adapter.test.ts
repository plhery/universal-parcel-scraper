import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { carrierIdFromName } from '../../core/catalog/hints.js';
import { detectCarrierMatch } from '../../core/detection/index.js';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { ALICE_LICENSE, ALICE_TRACE } from '../esbjerg-gods/alicetms.js';
import { adapter } from './adapter.js';

// An invented number, and the tracker's answer for it.
const UNKNOWN = '99000000017';
const missing = readFileSync(new URL('./fixtures/not-found.json', import.meta.url), 'utf8');
const LICENSE = JSON.stringify({ ContentEncoding: null, ContentType: null, Data: { License1: '00000000-0000-0000-0000-000000000000', NamePrefix: 'RDK' },
  JsonRequestBehavior: 1, MaxJsonLength: null, RecursionLimit: null });
const reply = (body: string, status = 200) => new Response(body, { status, headers: { 'Content-Type': 'application/json; charset=utf-8' } });
const environment = (fetcher: typeof fetch) => ({ fetcher, recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });

describe('TJW Fragt', () => {
  it('takes the firm’s names and claims no shape', () => {
    for (const name of ['TJW Fragt', 'TJW Fragt A/S', 'Rømming Dankurér']) expect(carrierIdFromName(name), name).toBe('tjw-fragt');
    expect(detectCarrierMatch('RDK0000000001').candidates ?? []).not.toContain('tjw-fragt');
  });

  it('asks its AliceTMS company for the number and its key, and reads the empty list as not found', async () => {
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async (url) => reply(String(url) === ALICE_LICENSE ? LICENSE : missing));
    await expect(adapter(environment(fetcher)).track({ number: ` ${UNKNOWN} ` })).rejects.toMatchObject({ kind: 'not_found' });
    expect(fetcher.mock.calls.map(([url, init]) => [String(url), JSON.parse(String(init!.body))])).toEqual(expect.arrayContaining([
      [ALICE_TRACE, { customer: 'romming', shipmentRef: UNKNOWN }],
      [ALICE_LICENSE, { customer: 'romming' }],
    ]));
    expect(fetcher).toHaveBeenCalledTimes(2);
    // A company the platform does not know gets an empty list too: only its key tells it apart.
    const forgotten = vi.fn<typeof fetch>().mockImplementation(async (url) => reply(String(url) === ALICE_LICENSE ? JSON.stringify({ Data: null }) : missing));
    await expect(adapter(environment(forgotten)).track({ number: UNKNOWN })).rejects.toMatchObject({ kind: 'transport' });
  });

  it('sends nothing for a number the tracker cannot be asked for', async () => {
    const fetcher = vi.fn<typeof fetch>();
    for (const number of ['RDK1', 'TRACKING', `${UNKNOWN},${UNKNOWN}`, '1'.repeat(41)]) {
      await expect(adapter(environment(fetcher)).track({ number }), number).rejects.toMatchObject({ kind: 'invalid_input' });
    }
    expect(fetcher).not.toHaveBeenCalled();
  });
});
