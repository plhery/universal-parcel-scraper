import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { carrierIdFromName } from '../../core/catalog/hints.js';
import { detectCarrierMatch } from '../../core/detection/index.js';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { adapter } from './adapter.js';
import { ALICE_LICENSE, ALICE_TRACE } from './alicetms.js';

// An invented number, the tracker's answer for it, and the synthetic found reply.
const UNKNOWN = '99000000017';
const NUMBER = 'EG0000000001';
const fixture = (name: string) => readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8');
const found = fixture('found.json');
const missing = fixture('not-found.json');
const LICENSE = JSON.stringify({ ContentEncoding: null, ContentType: null, Data: { License1: '00000000-0000-0000-0000-000000000000', NamePrefix: 'EG' },
  JsonRequestBehavior: 1, MaxJsonLength: null, RecursionLimit: null });
const reply = (body: string, status = 200) => new Response(body, { status, headers: { 'Content-Type': 'application/json; charset=utf-8' } });
const environment = (fetcher: typeof fetch) => ({ fetcher, recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });
const body = (init: RequestInit | undefined) => JSON.parse(String(init!.body)) as Record<string, string>;

/** A tracker whose companies answer `traces` by name, and know the company unless `licenses` says otherwise. */
const tracker = (traces: Record<string, () => Response>, licenses: Record<string, () => Response> = {}) =>
  vi.fn<typeof fetch>().mockImplementation(async (url, init) => {
    const { customer } = body(init);
    if (String(url) === ALICE_LICENSE) return (licenses[customer!] ?? (() => reply(LICENSE)))();
    return (traces[customer!] ?? (() => reply(missing)))();
  });

describe('Esbjerg Gods', () => {
  it('takes the firm’s names and claims no shape', () => {
    for (const name of ['Esbjerg Gods', 'Esbjerg Gods A/S']) expect(carrierIdFromName(name), name).toBe('esbjerg-gods');
    expect(detectCarrierMatch(NUMBER).candidates ?? []).not.toContain('esbjerg-gods');
  });

  it('asks both of its companies for the number and their key, and reads an empty list from both as not found', async () => {
    const fetcher = tracker({});
    await expect(adapter(environment(fetcher)).track({ number: ` ${UNKNOWN} ` })).rejects.toMatchObject({ kind: 'not_found' });
    const calls = fetcher.mock.calls.map(([url, init]) => [String(url), body(init)]);
    expect(calls).toEqual(expect.arrayContaining([
      [ALICE_TRACE, { customer: 'Esbjerg-gods', shipmentRef: UNKNOWN }],
      [ALICE_TRACE, { customer: 'Esbjerg Gods Sjælland', shipmentRef: UNKNOWN }],
      [ALICE_LICENSE, { customer: 'Esbjerg-gods' }],
      [ALICE_LICENSE, { customer: 'Esbjerg Gods Sjælland' }],
    ]));
    expect(calls).toHaveLength(4);
    expect(fetcher.mock.calls[0]![1]).toMatchObject({ method: 'POST', redirect: 'manual', signal: expect.any(AbortSignal),
      headers: expect.objectContaining({ 'Content-Type': 'application/json;charset=UTF-8' }) });
    expect(adapter(environment(fetcher)).recognize).toBeUndefined();
  });

  it('reads the shipment whichever company holds it', async () => {
    const fetcher = tracker({ 'Esbjerg Gods Sjælland': () => reply(found) });
    await expect(adapter(environment(fetcher)).track({ number: NUMBER })).resolves.toMatchObject({ last_status_text: 'Leveret',
      last_update: '2026-03-10T14:05:00.000Z' });
    // A company that failed does not hide what the other holds.
    const partly = tracker({ 'Esbjerg-gods': () => reply('', 502), 'Esbjerg Gods Sjælland': () => reply(found) });
    await expect(adapter(environment(partly)).track({ number: NUMBER })).resolves.toMatchObject({ last_status_text: 'Leveret' });
  });

  it('keeps a company the platform no longer knows, a failed company and a refusal apart from a missing parcel', async () => {
    const forgotten = tracker({}, { 'Esbjerg Gods Sjælland': () => reply('<html>Server Error</html>', 500) });
    await expect(adapter(environment(forgotten)).track({ number: UNKNOWN })).rejects.toMatchObject({ kind: expect.not.stringMatching(/^not_found$/) });
    const unlicensed = tracker({}, { 'Esbjerg-gods': () => reply(JSON.stringify({ Data: null })) });
    await expect(adapter(environment(unlicensed)).track({ number: UNKNOWN })).rejects.toMatchObject({ kind: 'transport' });
    const failed = tracker({ 'Esbjerg-gods': () => reply('', 404) });
    await expect(adapter(environment(failed)).track({ number: UNKNOWN })).rejects.toMatchObject({ kind: 'transport' });
    const throttled = tracker({ 'Esbjerg Gods Sjælland': () => reply('', 429) });
    await expect(adapter(environment(throttled)).track({ number: UNKNOWN })).rejects.toMatchObject({ kind: 'rate_limited' });
    const other = tracker({ 'Esbjerg-gods': () => reply(found) });
    await expect(adapter(environment(other)).track({ number: 'EG0000000009' })).rejects.toMatchObject({ kind: 'indeterminate' });
  });

  it('sends nothing for a number the tracker cannot be asked for', async () => {
    const fetcher = vi.fn<typeof fetch>();
    for (const number of ['EG01', 'TRACKING', `${NUMBER},${NUMBER}`, '1'.repeat(41)]) {
      await expect(adapter(environment(fetcher)).track({ number }), number).rejects.toMatchObject({ kind: 'invalid_input' });
    }
    expect(fetcher).not.toHaveBeenCalled();
  });
});
