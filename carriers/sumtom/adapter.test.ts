import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { carrierIdFromName } from '../../core/catalog/hints.js';
import { detectCarrierMatch } from '../../core/detection/index.js';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { adapter, TENANT } from './adapter.js';
import { parseEccangTrack } from './eccang.js';

// A made-up number, and Sumtom's page for it.
const UNKNOWN = 'ZQ9900000017';
const notFound = readFileSync(new URL('./fixtures/not-found.html', import.meta.url), 'utf8');
// CENTEX's pages on the same software, for its public sample: its waybill and the Correios number of the same parcel.
const centex = (name: string) => readFileSync(new URL(`../centex/fixtures/${name}.html`, import.meta.url), 'utf8');
const WAYBILL = 'ZJ00471201019000851';
const CORREIOS = 'NX031367846BR';
const reply = (body: string, status = 200) => new Response(body, { status, headers: { 'Content-Type': 'text/html; charset=UTF-8' } });
const environment = (fetcher: typeof fetch) => ({ fetcher, recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });

describe('Sumtom', () => {
  it('takes the forwarder’s names and claims no shape', () => {
    for (const name of ['Sumtom', 'SUMTOM', '三通供应链', '三通物流有限公司']) expect(carrierIdFromName(name), name).toBe('sumtom');
    expect(detectCarrierMatch(UNKNOWN).candidates ?? []).not.toContain('sumtom');
  });

  it('asks its order system’s tracker for the whole number, and reads the empty list as not found', async () => {
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async () => reply(notFound));
    await expect(adapter(environment(fetcher)).track({ number: ` ${UNKNOWN.toLowerCase()} ` })).rejects.toMatchObject({ kind: 'not_found' });
    expect(String(fetcher.mock.calls[0]![0])).toBe(`http://119.23.34.110:8088/default/index/track?trackNos=${UNKNOWN}`);
    expect(fetcher.mock.calls[0]![1]).toMatchObject({ method: 'GET', redirect: 'manual', signal: expect.any(AbortSignal) });
    await expect(adapter(environment(fetcher)).recognize!(UNKNOWN)).resolves.toEqual({ known: false });
    // A moved page is no answer about the parcel.
    const moved = vi.fn<typeof fetch>().mockImplementation(async () => reply('', 302));
    await expect(adapter(environment(moved)).track({ number: UNKNOWN }, { budgetMs: 2_000 })).rejects.toMatchObject({ kind: 'transport' });
  });

  it('reads a shipment’s scans on their wall clocks, with the number it travels under onward', () => {
    const result = parseEccangTrack(TENANT, centex('archived-transit'), WAYBILL);
    expect(result).toMatchObject({ last_status_text: 'objeto postado', last_update: null, last_update_local: '2020-10-22T13:58:00',
      destination_country: 'BR', delivery_tracking_number: CORREIOS });
    expect(result.events).toHaveLength(5);
    expect(result.events!.every((event) => event.local_time && !event.time)).toBe(true);
    expect(result.events![2]).toMatchObject({ local_time: '2020-10-21T17:13:32', location: '坂田', description: 'Departed Facility in SHENZHEN' });
    const delivered = parseEccangTrack(TENANT, centex('delivered'), CORREIOS);
    expect(delivered).toMatchObject({ status: 'delivered', current_stage: 'delivered', last_update_local: '2020-11-09T14:00:00' });
    expect(delivered.delivery_tracking_number).toBeUndefined();
  });

  it('keeps another shipment, a check page or another page apart from a missing parcel', () => {
    expect(() => parseEccangTrack(TENANT, centex('delivered'), UNKNOWN)).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    expect(() => parseEccangTrack(TENANT, '<html><script>var arg1="acw_sc__v2"</script></html>', UNKNOWN)).toThrow(expect.objectContaining({ kind: 'challenge' }));
    expect(() => parseEccangTrack(TENANT, '<html><body>502 Bad Gateway</body></html>', UNKNOWN)).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    const unreadable = centex('delivered').replace(/2020-11-09 14:00:00/g, 'yesterday');
    expect(() => parseEccangTrack(TENANT, unreadable, CORREIOS)).toThrow(expect.objectContaining({ kind: 'schema' }));
  });

  it('sends nothing for a number the tracker cannot be asked for', async () => {
    const fetcher = vi.fn<typeof fetch>();
    for (const number of ['TEST', 'ZQABCDEFGH', `${UNKNOWN},${UNKNOWN}`, 'x'.repeat(41)]) {
      await expect(adapter(environment(fetcher)).track({ number }), number).rejects.toMatchObject({ kind: 'invalid_input' });
    }
    expect(fetcher).not.toHaveBeenCalled();
  });
});
