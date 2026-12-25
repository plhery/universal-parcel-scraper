import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { viewerText } from '../../testing/viewerText.js';
import { adapter } from './adapter.js';
import { parseFastwayReply } from './parser.js';
import { statusMap } from './status.js';

// The two public labels cited in numbers.json, with the page's executable scripts omitted.
const fixture = (name: string) => readFileSync(new URL(`./fixtures/${name}.txt`, import.meta.url), 'utf8');
const delivered = fixture('delivered');
const attempt = fixture('attempt');

describe('Fastway South Africa tracking', () => {
  it('reads the local scans and their distinct stages', () => {
    const result = parseFastwayReply(delivered, 'D60012157810');
    expect(result).toMatchObject({ current_stage: 'delivered', last_update_local: '2026-11-17T18:37:26' });
    expect(result.events?.map(scan => [scan.provider_code, scan.stage])).toEqual([
      ['YES', 'delivered'], ['ONB', 'out_for_delivery'], ['H15', 'in_transit'], ['PPP', 'in_transit'],
      ['RAW', 'in_transit'], ['ADD', 'in_transit'], ['CIP', 'customs'], ['C47', 'registered'],
    ]);
    expect(result.events?.[0]).toMatchObject({ location: 'Johannesburg', description: 'Your parcel has been delivered and signed for.' });
  });

  it('names who signed for a delivered parcel, for its owner alone', () => {
    const signed = (name: string, wording = 'Your parcel has been delivered and signed for.') => parseFastwayReply(
      delivered.replace(/<td>Name: [^<]*<\/td>/g, `<td>Name: ${name}</td>`).replace('Your parcel has been delivered and signed for.', wording), 'D60012157810');
    const result = signed('SAMPLE RECEIVER');
    expect(result.signed_by).toBe('SAMPLE RECEIVER');
    expect(viewerText(result)).not.toMatch(/SAMPLE|RECEIVER/);
    expect(signed('Customer').signed_by).toBe('Recipient');
    for (const name of ['', '-', 'N/A']) expect(signed(name), name).not.toHaveProperty('signed_by');
    // A regional signature can be the on-forwarder's.
    expect(signed('SAMPLE RECEIVER', 'Signature obtained')).not.toHaveProperty('signed_by');
  });

  it('keeps the failed attempt and removes an exact duplicate delivery scan', () => {
    const result = parseFastwayReply(attempt, 'B10010799111');
    expect(result.events).toHaveLength(7);
    expect(result.events?.filter(scan => scan.stage === 'delivered')).toHaveLength(1);
    expect(result.events).toContainEqual(expect.objectContaining({ stage: 'failed_attempt', provider_code: 'FD3' }));
    expect(result.events?.at(-1)?.stage).toBe('accepted');
  });

  it('reads a linehaul between two depots by its wording, since its code is the depot it goes to', () => {
    const wording = "Your parcel is currently in transit between our &#39;Johannesburg&#39; and &#39;Pretoria&#39; depots.";
    const moved = delivered.replace('Your parcel has been delivered and signed for.', wording).replace(/data-scanstatus=(\\?["'])YES\1/, 'data-scanstatus=$1PRY$1');
    expect(parseFastwayReply(moved, 'D60012157810')).toMatchObject({ current_stage: 'in_transit', last_status_text: "Your parcel is currently in transit between our 'Johannesburg' and 'Pretoria' depots." });
    expect(statusMap.stage('PRY', 'Your parcel is at our depot.')).toBeUndefined();
  });

  it('reads a depot taking the parcel in by its wording, since its code is that depot', () => {
    for (const [code, depot] of [['O01', 'Pretoria'], ['O41', 'Klerksdorp'], ['O99', 'Example Town']] as const) {
      expect(statusMap.stage(code, `your parcel has been received in the ${depot.toLowerCase()} depot.`), depot).toBe('in_transit');
      const taken = delivered.replace('Your parcel has been delivered and signed for.', `Your parcel has been received in the ${depot} depot.`)
        .replace(/data-scanstatus=(\\?["'])YES\1/, `data-scanstatus=$1${code}$1`);
      expect(parseFastwayReply(taken, 'D60012157810').events?.[0], depot).toMatchObject({ provider_code: code, stage: 'in_transit', stage_source: 'carrier_map' });
    }
  });

  it('preserves a regional signature wording without calling it delivered', () => {
    const signed = delivered.replace('Your parcel has been delivered and signed for.', 'Signature obtained');
    expect(parseFastwayReply(signed, 'D60012157810').events?.[0]).toMatchObject({ description: 'Signature obtained', provider_code: 'YES' });
    expect(parseFastwayReply(signed, 'D60012157810').events?.[0]).not.toHaveProperty('stage');
  });

  it('binds to the label and distinguishes a no-scans reply from malformed data', () => {
    expect(() => parseFastwayReply(delivered, 'CN261107024285')).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    expect(() => parseFastwayReply(fixture('no-scans'), 'Z99000000007')).toThrow(expect.objectContaining({ name: 'NoHistoryError' }));
    expect(() => parseFastwayReply(`arbitrary(${delivered});`, 'D60012157810')).toThrow(expect.objectContaining({ kind: 'schema' }));
    expect(() => parseFastwayReply('<title>Just a moment...</title>', 'D60012157810')).toThrow(expect.objectContaining({ kind: 'challenge' }));
  });

  it('sends one whole label through the supplied HTTP transport', async () => {
    const fetcher = vi.fn<typeof fetch>(async () => new Response(delivered));
    const tracker = adapter({ fetcher, recorder: NOOP_RECORDER, env: {}, trawl: null,
      browserExecutablePath: null, userAgent: 'Test/1.0' });
    await expect(tracker.track({ number: 'd60012157810' })).resolves.toMatchObject({ status: 'delivered' });
    expect(fetcher).toHaveBeenCalledExactlyOnceWith('https://www.fastway.co.za/tracking-api21/?callback=parcelTracking&LabelNo=D60012157810',
      expect.objectContaining({ redirect: 'manual', signal: expect.any(AbortSignal) }));
  });

  it('recognizes a label with scans and reads the no-scans reply as no parcel under it', async () => {
    const reply = vi.fn<() => string>(() => delivered);
    const fetcher = vi.fn<typeof fetch>(async () => new Response(reply()));
    const tracker = adapter({ fetcher, recorder: NOOP_RECORDER, env: {}, trawl: null,
      browserExecutablePath: null, userAgent: 'Test/1.0' });
    await expect(tracker.recognize!('D60012157810')).resolves.toMatchObject({ known: true });
    reply.mockReturnValue(fixture('no-scans').replace('Z99000000007', 'D79999999998'));
    await expect(tracker.recognize!('D79999999998')).resolves.toEqual({ known: false });
    reply.mockReturnValue('parcelTracking({"error":"Service unavailable"});');
    await expect(tracker.recognize!('D89999999993')).rejects.toMatchObject({ kind: 'indeterminate' });
    await expect(tracker.recognize!('D6-0012')).resolves.toEqual({ known: false });
    expect(fetcher).toHaveBeenCalledTimes(3);
  });
});
