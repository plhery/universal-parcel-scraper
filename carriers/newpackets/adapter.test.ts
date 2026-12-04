import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { detectCarrierMatch } from '../../core/detection/index.js';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { adapter, NEWPACKETS_LOOKUP, newpacketsPayload, NewpacketsTracker } from './adapter.js';
import { normalizeNewpacketsNumber, parseNewpackets } from './parser.js';
import { statusMap } from './status.js';

// The lookup's own answer for an invented number, and an invented parcel in the layout the tracking page's script
// reads: no NewPackets number is public.
const NUMBER = 'NP990101017';
const UNKNOWN = 'NP2099000000017';
const found = readFileSync(new URL('./fixtures/found-synthetic.json', import.meta.url), 'utf8');
const missing = readFileSync(new URL('./fixtures/not-found.json', import.meta.url), 'utf8');
const response = (body: string, init: ResponseInit = {}) => new Response(body,
  { status: 200, headers: { 'content-type': 'application/json;charset=UTF-8' }, ...init });
const lookup = (body: string, init?: ResponseInit, number = UNKNOWN) =>
  new NewpacketsTracker({ fetcher: vi.fn<typeof fetch>().mockResolvedValue(response(body, init)) }).fetch(number, { budgetMs: 5000 });
type Entry = { tracking_number: string; bean?: Record<string, unknown> | null; detail?: Record<string, unknown>[] };
const reply = (change: (entry: Entry) => void) => {
  const payload = JSON.parse(found) as { data: Entry[] };
  change(payload.data[0]!);
  return payload;
};

describe('NewPackets tracking lookup', () => {
  it('posts the whole number to the page\'s lookup through the supplied transport, trusting the expired certificate', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(response(found));
    const recorder = { ...NOOP_RECORDER, step: vi.fn(), lookup: vi.fn() };
    const result = await new NewpacketsTracker({ fetcher, recorder, userAgent: 'SyntheticHost/1.0' }).fetch(' np-9901 01017 ', { budgetMs: 5000 });
    expect(result.events).toHaveLength(4);
    expect(fetcher).toHaveBeenCalledOnce();
    const [url, init] = fetcher.mock.calls[0]!;
    expect(String(url)).toBe(NEWPACKETS_LOOKUP);
    expect(init).toMatchObject({ method: 'POST', body: `ids=${NUMBER}`, redirect: 'manual', signal: expect.any(AbortSignal),
      headers: { 'User-Agent': 'SyntheticHost/1.0', 'X-Requested-With': 'XMLHttpRequest' } });
    expect((init as { dispatcher?: unknown }).dispatcher).toBeDefined();
    expect(recorder.step).toHaveBeenCalledWith(expect.objectContaining({ carrier: 'newpackets', step: 'direct', outcome: 'ok' }));
  });

  it('reads the rows newest first on their wall clocks and the stage from the summary status', () => {
    const result = parseNewpackets(newpacketsPayload(200, found), NUMBER);
    expect(result).toMatchObject({ status: 'in_transit', current_stage: 'in_transit', current_stage_source: 'carrier_map',
      provider_code: 'InTransit', last_status_text: 'Arrived at the destination airport', last_update: null,
      last_update_local: '2099-01-08T07:30:00', expected_delivery: null });
    expect(result.events!.map((event) => [event.local_time, event.description])).toEqual([
      ['2099-01-08T07:30:00', 'Arrived at the destination airport'],
      ['2099-01-05T22:10:00', 'Departed from the origin airport'],
      ['2099-01-03T16:05:00', 'Shipment received at the Shenzhen warehouse'],
      ['2099-01-01T09:12:40', 'Shipment information received'],
    ]);
    const delivered = reply((entry) => { entry.bean!.tracking_status = 'Delivered'; });
    expect(parseNewpackets(delivered, NUMBER)).toMatchObject({ status: 'delivered', current_stage: 'delivered', provider_code: 'Delivered' });
    // A status the page does not name leaves the stage to the rows' wording.
    const unnamed = reply((entry) => { entry.bean!.tracking_status = 'Pending'; });
    expect(parseNewpackets(unnamed, NUMBER).provider_code).toBe('Pending');
  });

  it('reads an entry without a summary or rows as not found and anything else as a failure', async () => {
    expect(() => parseNewpackets(newpacketsPayload(200, missing), UNKNOWN)).toThrow(expect.objectContaining({ kind: 'not_found' }));
    expect(() => parseNewpackets(reply((entry) => { entry.bean = { tracking_status: 'NotFound' }; entry.detail = []; }), NUMBER))
      .toThrow(expect.objectContaining({ kind: 'not_found' }));
    // The entry must name the number asked.
    expect(() => parseNewpackets(newpacketsPayload(200, found), 'NP990101018')).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    expect(() => parseNewpackets({ code: '1', msg: 'system busy' }, UNKNOWN)).toThrow(expect.objectContaining({ kind: 'schema' }));
    expect(() => parseNewpackets(reply((entry) => { entry.detail![0]!.tracking_time = '08/01/2099 07:30'; }), NUMBER))
      .toThrow(expect.objectContaining({ kind: 'schema' }));
    expect(() => parseNewpackets(reply((entry) => { entry.detail = {} as never; }), NUMBER)).toThrow(expect.objectContaining({ kind: 'schema' }));
    expect(() => parseNewpackets(reply((entry) => { entry.detail = [{ tracking_time: '', tracking_remark: 'Pending' }]; }), NUMBER))
      .toThrow(expect.objectContaining({ name: 'NoHistoryError', kind: 'indeterminate' }));
    await expect(lookup(missing)).rejects.toMatchObject({ kind: 'not_found' });
    await expect(lookup('<html><body>maintenance</body></html>')).rejects.toMatchObject({ kind: 'schema' });
    await expect(lookup(missing, { status: 502 })).rejects.toMatchObject({ kind: 'transport' });
    await expect(lookup('<html><title>Just a moment...</title></html>', { status: 403 })).rejects.toMatchObject({ kind: 'challenge' });
    await expect(lookup('', { status: 429, headers: { 'retry-after': '7' } })).rejects.toMatchObject({ kind: 'rate_limited' });
  });

  it('accepts 5 to 50 letters and digits with a digit only, without a request, and is never offered by detection', async () => {
    for (const number of ['NP12', 'NPABCDEF', `N${'1'.repeat(50)}`, 'NP990/101017', '']) {
      expect(() => normalizeNewpacketsNumber(number)).toThrow(expect.objectContaining({ kind: 'invalid_input' }));
    }
    const fetcher = vi.fn<typeof fetch>();
    await expect(new NewpacketsTracker({ fetcher }).fetch('NP1&ids=2')).rejects.toMatchObject({ kind: 'invalid_input' });
    expect(fetcher).not.toHaveBeenCalled();
    expect(adapter({ fetcher, recorder: NOOP_RECORDER } as never)).toMatchObject({ id: 'newpackets', steps: ['direct', 'retry'], recordsSteps: true });
    expect(detectCarrierMatch(NUMBER).candidates).not.toContain('newpackets');
  });

  it('maps the summary statuses the page names', () => {
    expect(statusMap.stage('Delivered', '')).toBe('delivered');
    expect(statusMap.stage('AvailableForPickup', '')).toBe('ready_for_pickup');
    expect(statusMap.stage('NotFound', '')).toBeUndefined();
  });
});
