import { readFileSync } from 'node:fs';
import { Agent } from 'undici';
import { describe, expect, it, vi } from 'vitest';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { fetchTrusting } from '../../core/transport/https.js';
import { viewerText } from '../../testing/viewerText.js';
import { DIGICERT_GLOBAL_G2_CA1 } from '../diakinisis/certificate.js';
import { adapter, LOOKUP } from './adapter.js';
import { parseHubReply } from './parser.js';

const trusting = vi.hoisted(() => vi.fn<typeof fetch>());
vi.mock('../../core/transport/https.js', () => ({ fetchTrusting: vi.fn(() => trusting) }));

const fixture = (name: string) => readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8');
const found = fixture('found.json');
const missing = fixture('not-found.json');
const reply = JSON.parse(found);
const result = reply.Results[0];
const record = result.records[0];
const withRecord = (fields: Record<string, unknown>) => JSON.stringify({ ...reply, Results: [{ ...result, records: [{ ...record, ...fields }] }] });
const withResult = (fields: Record<string, unknown>) => JSON.stringify({ ...reply, Results: [{ ...result, ...fields }] });
const NOW = Date.UTC(2026, 2, 20);
const NUMBER = 'HUB2026031000001';
const environment = (fetcher: typeof fetch) => ({ fetcher, recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });

describe('HUB Delivery', () => {
  it('reads the completion at its wall clock and the ship date by its day, newest first, with the parties and who took it', () => {
    const parsed = parseHubReply(withRecord({ '[SH_NAME]': 'Example Shipper', '[CN_NAME]': 'Example Consignee', '[SH_ADDRESS]': '1 Example Street',
      '[CN_ADDRESS]': '2 Sample Road', '[CN_CITY]': 'Exampleton', '[CN_STATE]': 'MA', '[CN_ZIP]': '00000', '[POD_RECBY]': 'Example Signer',
      '[NOTES_COMBINED]': 'Example note', '[REF_NUMBER]': ['EXAMPLE-REF'] }), ' hub2026031000001 ', NOW);
    expect(parsed.events).toEqual([
      { local_time: '2026-03-12T10:42:00', description: 'DELIVERED', stage: 'delivered', stage_source: 'wording:language' },
      { local_time: '2026-03-10', description: 'Shipped', stage: 'accepted', stage_source: 'carrier_map' },
    ]);
    expect(parsed).toMatchObject({ status: 'delivered', current_stage: 'delivered', last_status_text: 'DELIVERED', last_update: null,
      last_update_local: '2026-03-12T10:42:00', expected_delivery: null });
    expect(parsed).not.toHaveProperty('planned_events');
    expect(parsed).toMatchObject({ sender_name: 'Example Shipper', receiver_name: 'Example Consignee', receiver_address: '2 Sample Road\nExampleton, MA 00000',
      signed_by: 'Example Signer', weight_kg: 96.16 });
    expect(JSON.stringify(parsed)).not.toMatch(/Example (Street|note)|EXAMPLE-REF/);
    expect(viewerText(parsed)).not.toMatch(/Example (Consignee|Signer)|Sample Road/);
  });

  it('reads an open status at the record’s last change, with the scheduled delivery as a planned step', () => {
    const open = parseHubReply(withRecord({ '[Status_Service]': 'OUT FOR DELIVERY', '[DATE_DELIVERED]': '', '[POD_RECTIME]': '',
      '[MODIFICATION_TIMESTAMP]': '3/12/2026 7:05:00 AM' }), NUMBER, NOW);
    expect(parseHubReply(withRecord({ '[Status_Service]': 'REFUSED', '[POD_RECBY]': 'Example Signer' }), NUMBER, NOW)).not.toHaveProperty('signed_by');
    expect(open.events![0]).toEqual({ local_time: '2026-03-12T07:05:00', description: 'OUT FOR DELIVERY', stage: 'out_for_delivery', stage_source: 'wording:language' });
    expect(open).toMatchObject({ status: 'out_for_delivery', planned_events: [
      { local_time: '2026-03-12', description: 'Delivery scheduled, 8:00 AM - 12:00 PM', stage: 'delivered' }] });
    // A completion is the delivery unless its status says otherwise.
    expect(parseHubReply(withRecord({ '[Status_Service]': 'COMPLETE' }), NUMBER, NOW)).toMatchObject({ current_stage: 'delivered', current_stage_source: 'carrier_map' });
    expect(parseHubReply(withRecord({ '[Status_Service]': 'REFUSED' }), NUMBER, NOW)).toMatchObject({ current_stage: 'exception' });
    // A status the shared rules do not read leaves the ship date's stage.
    expect(parseHubReply(withRecord({ '[Status_Service]': 'EXAMPLE STATUS', '[DATE_DELIVERED]': '' }), NUMBER, NOW))
      .toMatchObject({ status: 'in_transit', current_stage: 'accepted', last_status_text: 'EXAMPLE STATUS' });
  });

  it('reads the not-found code as not found, a record without a status or a ship date yet as no history, and another code or number as inconclusive', () => {
    expect(() => parseHubReply(missing, 'HUBZZ0000001', NOW)).toThrow(expect.objectContaining({ kind: 'not_found' }));
    expect(() => parseHubReply(missing, 'HUBZZ0000002', NOW)).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    expect(() => parseHubReply(withResult({ errorCode: '400', records: [] }), NUMBER, NOW)).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    const ahead = () => parseHubReply(withRecord({ '[DATE_SHIPPED]': '03/25/2026', '[Status_Service]': '', '[DATE_DELIVERED]': '', '[DATE_SCHEDULED]': '03/27/2026' }), NUMBER, NOW);
    expect(ahead).toThrow(expect.objectContaining({ name: 'NoHistoryError' }));
    try {
      ahead();
    } catch (error) {
      expect(error).toMatchObject({ plannedEvents: [{ local_time: '2026-03-27', stage: 'delivered' }] });
    }
  });

  it('refuses a browser check and replies it cannot read', () => {
    expect(() => parseHubReply('<html><title>Just a moment...</title></html>', NUMBER, NOW)).toThrow(expect.objectContaining({ kind: 'challenge' }));
    for (const body of ['<html></html>', '{}', JSON.stringify({ Results: {} }), JSON.stringify({ Results: ['x'] }), withResult({ records: [] }),
      withRecord({ '[DATE_SHIPPED]': '2026/03/10' }), withRecord({ '[DATE_DELIVERED]': '02/30/2026' }), withRecord({ '[POD_RECTIME]': '25:10' }),
      withRecord({ '[Status_Service]': { code: 'D' } })]) {
      expect(() => parseHubReply(body, NUMBER, NOW), body.slice(0, 60)).toThrow(expect.objectContaining({ kind: 'schema' }));
    }
  });

  it('asks for the number alone as the tracking page does, and treats another HTTP answer as an unavailable tracker', async () => {
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async () => new Response(missing, { status: 200 }));
    const tracker = adapter(environment(fetcher));
    await expect(tracker.track({ number: 'hubzz 0000001' })).rejects.toMatchObject({ kind: 'not_found' });
    await expect(tracker.recognize!('HUBZZ0000001')).resolves.toEqual({ known: false });
    expect(String(fetcher.mock.calls[0]![0])).toBe(`${LOOKUP}?searchfor=HUBZZ0000001`);
    // The server leaves DigiCert's intermediate out: a host's fetcher gets a dispatcher that trusts it, the global fetch trusts it too.
    expect((fetcher.mock.calls[0]![1] as { dispatcher?: unknown }).dispatcher).toBeInstanceOf(Agent);
    trusting.mockImplementation(async () => new Response(missing, { status: 200 }));
    await expect(adapter({ recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null }).track({ number: 'HUBZZ0000001' }))
      .rejects.toMatchObject({ kind: 'not_found' });
    expect(fetchTrusting).toHaveBeenCalledWith([DIGICERT_GLOBAL_G2_CA1]);
    const answered = vi.fn<typeof fetch>().mockImplementation(async () => new Response(found, { status: 200 }));
    await expect(adapter(environment(answered)).recognize!(NUMBER)).resolves.toMatchObject({ known: true });
    for (const number of ['HUB1,HUB2', 'ABCDEFGH', 'H1']) {
      await expect(tracker.track({ number }), number).rejects.toMatchObject({ kind: 'invalid_input' });
    }
    const throttled = vi.fn<typeof fetch>().mockResolvedValue(new Response('', { status: 429 }));
    await expect(adapter(environment(throttled)).track({ number: NUMBER })).rejects.toMatchObject({ kind: 'rate_limited' });
    const moved = vi.fn<typeof fetch>().mockResolvedValue(new Response('', { status: 404 }));
    await expect(adapter(environment(moved)).track({ number: NUMBER })).rejects.toMatchObject({ kind: 'transport' });
  });
});
