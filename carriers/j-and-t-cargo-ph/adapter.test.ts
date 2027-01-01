import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { adapter } from './adapter.js';
import { JNT_CARGO_PH } from './parser.js';

const WAYBILL = '310003623023';
const fixture = (name: string) => readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8');
const carrier = (fetcher: typeof fetch) => adapter({ fetcher, recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });

describe('J&T Cargo Philippines', () => {
  it('asks its own network for the whole waybill with one anonymous request', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(new Response(fixture('delivered.json')));
    const recorder = { ...NOOP_RECORDER, step: vi.fn() };
    const direct = adapter({ fetcher, recorder, env: {}, trawl: null, browserExecutablePath: null, userAgent: 'SyntheticHost/1.0' });
    await expect(direct.track({ number: WAYBILL }, { budgetMs: 3000 })).resolves.toMatchObject({ status: 'delivered' });
    expect(fetcher).toHaveBeenCalledOnce();
    expect(fetcher.mock.calls[0]![0]).toBe('https://office.jtcargo.com.ph/official/waybill/trackingCustomerByWaybillNo');
    const init = fetcher.mock.calls[0]![1]!;
    expect(init).toMatchObject({ method: 'POST', headers: { 'Content-Type': 'application/json', 'User-Agent': 'SyntheticHost/1.0' } });
    // Without it the feed labels its scans in Chinese, whatever the body's langType says.
    expect(init.headers).toMatchObject({ language: 'EN' });
    expect(JSON.parse(String(init.body))).toEqual({ waybillNo: WAYBILL, langType: 'EN', searchWaybillOrCustomerOrderId: '1' });
    expect(recorder.step).toHaveBeenCalledWith(expect.objectContaining({ carrier: 'j-and-t-cargo-ph', step: 'direct', outcome: 'ok' }));
  });

  it('reads the history by its codes, with wall clocks, the recipient’s city and the courier of the round', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(new Response(fixture('delivered.json')));
    const result = await carrier(fetcher).track({ number: WAYBILL });
    expect(result).toMatchObject({ status: 'delivered', current_stage: 'delivered', current_stage_source: 'carrier_map',
      last_update: null, last_update_local: '2026-02-13T09:21:47', service_name: 'Standard Cargo', receiver_address: 'MANDALUYONG',
      courier_name: 'Example Courier', courier_phone: '00000000000',
      events: [
        { provider_code: '100', stage: 'delivered', description: 'Have been received', location: 'MANDALUYONG, METRO-MANILA' },
        { provider_code: '94', stage: 'out_for_delivery', description: 'Dispatching' },
        { provider_code: '92', stage: 'in_transit', description: 'Transporting' },
        { provider_code: '50', stage: 'in_transit', location: 'VALENZUELA-CITY, METRO-MANILA' },
        { provider_code: '90', stage: 'in_transit' },
        { provider_code: '50', stage: 'in_transit', location: 'TONDO I/II, METRO-MANILA' },
        { provider_code: '10', stage: 'accepted', description: 'Have taken', local_time: '2026-02-12T13:34:38' },
      ] });
    expect(result.events!.every(event => !event.time && !event.instant)).toBe(true);
    const serialized = JSON.stringify(result);
    for (const text of ['Example Recipient', 'Example Staff', 'private-proof', 'Picked up', 'accepted by myself']) expect(serialized).not.toContain(text);
  });

  it('keeps its placeholder for a waybill it does not hold inconclusive, named as its answer', async () => {
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async () => new Response(fixture('unknown.json')));
    await expect(carrier(fetcher).track({ number: '800000000001' })).rejects.toMatchObject({
      kind: 'indeterminate', reason: 'portal_not_found', provider: 'j-and-t-cargo-ph' });
    await expect(carrier(fetcher).recognize!('800000000001')).resolves.toEqual({ known: false });
    // The reply of another waybill is never read as this one's.
    await expect(carrier(fetcher).track({ number: WAYBILL })).rejects.toMatchObject({ kind: 'schema' });
  });

  it('takes the waybills its tracking page takes, and asks nothing about others', async () => {
    for (const number of ['800000000002', '8000000000021', 'R12345678', 'r12345678', 'JTC512345678901']) expect(JNT_CARGO_PH.accepts(number.toUpperCase())).toBe(true);
    const fetcher = vi.fn<typeof fetch>();
    for (const number of ['80000000000', '80000000000212', 'R1234567', 'JTC612345678901', 'JT0000000000001']) {
      await expect(carrier(fetcher).track({ number })).rejects.toMatchObject({ kind: 'invalid_input', provider: 'j-and-t-cargo-ph' });
      await expect(carrier(fetcher).recognize!(number)).resolves.toEqual({ known: false });
    }
    expect(fetcher).not.toHaveBeenCalled();
  });

  it('names its own network in errors', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(new Response('busy', { status: 503 }));
    await expect(carrier(fetcher).track({ number: WAYBILL })).rejects.toMatchObject({
      kind: 'maintenance', provider: 'j-and-t-cargo-ph', message: expect.stringContaining('J&T Cargo Philippines') });
  });
});
