import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { detectCarrierMatch } from '../../core/detection/index.js';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { adapter, FEMTOO_LOOKUP, femtooPayload, FemtooTracker } from './adapter.js';
import { normalizeFemtooNumber, parseFemtoo } from './parser.js';

// The lookup's own answer for an invented number, and an invented order in the layout the tracking page's script
// reads: no Femtoo number is public.
const NUMBER = 'FT990101017';
const UNKNOWN = 'FT2099000000017';
const found = readFileSync(new URL('./fixtures/found-synthetic.json', import.meta.url), 'utf8');
const missing = readFileSync(new URL('./fixtures/not-found.json', import.meta.url), 'utf8');
const response = (body: string, init: ResponseInit = {}) => new Response(body,
  { status: 200, headers: { 'content-type': 'application/json' }, ...init });
const lookup = (body: string, init?: ResponseInit, number = UNKNOWN) =>
  new FemtooTracker({ fetcher: vi.fn<typeof fetch>().mockResolvedValue(response(body, init)) }).fetch(number, { budgetMs: 5000 });
type Order = Record<string, unknown> & { traces: Record<string, unknown>[] };
const reply = (change: (order: Order) => void) => {
  const payload = JSON.parse(found) as { data: Order[] };
  change(payload.data[0]!);
  return payload;
};

describe('Femtoo tracking lookup', () => {
  it('posts the whole number to the tracker\'s lookup through the supplied transport', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(response(found));
    const recorder = { ...NOOP_RECORDER, step: vi.fn(), lookup: vi.fn() };
    const result = await new FemtooTracker({ fetcher, recorder, userAgent: 'SyntheticHost/1.0' }).fetch(' ft-9901 01017 ', { budgetMs: 5000 });
    expect(result.events).toHaveLength(4);
    expect(fetcher).toHaveBeenCalledOnce();
    const [url, init] = fetcher.mock.calls[0]!;
    expect(String(url)).toBe(FEMTOO_LOOKUP);
    expect(init).toMatchObject({ method: 'POST', body: JSON.stringify({ codes: NUMBER }), redirect: 'manual', signal: expect.any(AbortSignal),
      headers: { 'User-Agent': 'SyntheticHost/1.0', 'Content-Type': 'application/json' } });
    expect(recorder.step).toHaveBeenCalledWith(expect.objectContaining({ carrier: 'femtoo', step: 'direct', outcome: 'ok' }));
  });

  it('reads the rows newest first on their wall clocks and the stage from the status text', () => {
    const result = parseFemtoo(femtooPayload(200, found), NUMBER);
    expect(result).toMatchObject({ status: 'in_transit', current_stage: 'in_transit', last_status_text: '运输中',
      last_update: null, last_update_local: '2099-01-08T07:30:00', expected_delivery: null });
    expect(result.events!.map((event) => [event.local_time, event.location, event.description])).toEqual([
      ['2099-01-08T07:30:00', 'DUBAI', 'Arrived at the destination airport'],
      ['2099-01-05T22:10:00', 'SHENZHEN', 'Departed from the origin airport'],
      ['2099-01-03T16:05:00', 'SHENZHEN', 'Shipment received at the warehouse'],
      ['2099-01-01T09:12:40', undefined, 'Shipment information received'],
    ]);
    expect(parseFemtoo(reply((order) => { order.statusMsg = '已签收'; }), NUMBER)).toMatchObject({ status: 'delivered', current_stage: 'delivered' });
    // A status text the wording rules cannot read leaves the stage to the newest staged row.
    expect(parseFemtoo(reply((order) => { order.statusMsg = ''; }), NUMBER)).toMatchObject({ last_status_text: 'Arrived at the destination airport' });
  });

  it('reads an empty list as not found and anything else as a failure', async () => {
    expect(() => parseFemtoo(femtooPayload(200, missing), UNKNOWN)).toThrow(expect.objectContaining({ kind: 'not_found' }));
    // Only the order named by the whole number is read.
    expect(() => parseFemtoo(femtooPayload(200, found), 'FT990101018')).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    expect(() => parseFemtoo({ code: 500, msg: '失败' }, UNKNOWN)).toThrow(expect.objectContaining({ kind: 'schema' }));
    expect(() => parseFemtoo(reply((order) => { order.traces[0]!.time = '08/01/2099 07:30'; }), NUMBER))
      .toThrow(expect.objectContaining({ kind: 'schema' }));
    expect(() => parseFemtoo(reply((order) => { order.traces = {} as never; }), NUMBER)).toThrow(expect.objectContaining({ kind: 'schema' }));
    expect(() => parseFemtoo(reply((order) => { order.traces = []; }), NUMBER))
      .toThrow(expect.objectContaining({ name: 'NoHistoryError', kind: 'indeterminate' }));
    await expect(lookup(missing)).rejects.toMatchObject({ kind: 'not_found' });
    await expect(lookup('<html><body>maintenance</body></html>')).rejects.toMatchObject({ kind: 'schema' });
    await expect(lookup(missing, { status: 502 })).rejects.toMatchObject({ kind: 'transport' });
    await expect(lookup('<html><title>Just a moment...</title></html>', { status: 403 })).rejects.toMatchObject({ kind: 'challenge' });
    await expect(lookup('', { status: 429, headers: { 'retry-after': '7' } })).rejects.toMatchObject({ kind: 'rate_limited' });
  });

  it('accepts 5 to 40 letters and digits with a digit only, without a request, and is never offered by detection', async () => {
    for (const number of ['FT12', 'FTABCDEF', `F${'1'.repeat(40)}`, 'FT990/101017', '']) {
      expect(() => normalizeFemtooNumber(number)).toThrow(expect.objectContaining({ kind: 'invalid_input' }));
    }
    const fetcher = vi.fn<typeof fetch>();
    await expect(new FemtooTracker({ fetcher }).fetch('FT1,FT2')).rejects.toMatchObject({ kind: 'invalid_input' });
    expect(fetcher).not.toHaveBeenCalled();
    expect(adapter({ fetcher, recorder: NOOP_RECORDER } as never)).toMatchObject({ id: 'femtoo', steps: ['direct', 'retry'], recordsSteps: true });
    expect(detectCarrierMatch(NUMBER).candidates).not.toContain('femtoo');
  });
});
