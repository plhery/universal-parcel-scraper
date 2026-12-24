import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { viewerText } from '../../testing/viewerText.js';
import { adapter, LOOKUP } from './adapter.js';
import { parseSmartpostReply } from './parser.js';

const fixture = (name: string) => readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8');
const found = fixture('found.json');
const missing = fixture('not-found.json');
const reply = JSON.parse(found) as { Results: Record<string, unknown>[] };
const [origin] = reply.Results;
const NUMBER = 'SPG2026030200001';
const withSteps = (...steps: Record<string, unknown>[]) => JSON.stringify({ ...reply, Results: [origin, ...steps] });
const step = (fields: Record<string, unknown>) => ({ SiteName: 'SMARTPOST GENOVA', Date: '2026-03-04 11:00:00', State: 'In lavorazione', Note: '', Fase: 2, ...fields });
const environment = (fetcher: typeof fetch) => ({ fetcher, recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });

describe('Smartpost Genova', () => {
  it('reads the dated steps newest first at their wall clocks, once each, staged by their phase and wording', () => {
    const result = parseSmartpostReply(found, ' spg2026030200001 ');
    expect(result.events).toEqual([
      { local_time: '2026-03-03T10:42:00', description: 'Consegnato', location: 'SMARTPOST GENOVA', provider_code: '4', stage: 'delivered', stage_source: 'carrier_map' },
      { local_time: '2026-03-03T08:05:00', description: 'Uscita per il recapito', location: 'SMARTPOST GENOVA', provider_code: '3' },
      { local_time: '2026-03-02T09:14:00', description: 'Presa in carico', location: 'SMARTPOST GENOVA', provider_code: '1', stage: 'accepted', stage_source: 'wording:language' },
    ]);
    expect(result).toMatchObject({ status: 'delivered', current_stage: 'delivered', current_stage_source: 'carrier_map',
      last_status_text: 'Consegnato', last_update: null, last_update_local: '2026-03-03T10:42:00', expected_delivery: null });
    // The coordinates place the delivery.
    expect(JSON.stringify(result)).not.toMatch(/44\.4|Latitude/);
  });

  it('reads the note of the delivery, which can name who took the item, and no other step’s', () => {
    const result = parseSmartpostReply(found, 'SPG2026030200001');
    expect(result.delivery_note).toBe('Ritirato da DESTINATARIO ESEMPIO');
    expect(viewerText(result)).not.toContain('ESEMPIO');
    const last = (fields: Record<string, unknown>) => parseSmartpostReply(withSteps(step(fields)), NUMBER);
    expect(last({ State: 'Consegnato', Fase: 4 })).not.toHaveProperty('delivery_note');
    expect(last({ State: 'Mancato recapito', Fase: 5, Note: 'Citofono ESEMPIO' })).not.toHaveProperty('delivery_note');
  });

  it('reads phase 5 as a delivery that did not happen, which its wording can name more precisely', () => {
    const stage = (State: string, Fase: unknown = '5') => parseSmartpostReply(withSteps(step({ State, Fase })), NUMBER).current_stage;
    expect(stage('Mancato recapito')).toBe('failed_attempt');
    expect(stage('Consegnato')).toBe('failed_attempt');
    expect(stage('Destinatario sconosciuto')).toBe('exception');
    expect(stage('Reso al mittente')).toBe('returned');
    expect(stage('Esitato', 4)).toBe('delivered');
    expect(stage('Esitato', null)).toBeUndefined();
    expect(parseSmartpostReply(withSteps(step({ State: '<b>In consegna</b>', SiteName: '' })), NUMBER).events)
      .toEqual([{ local_time: '2026-03-04T11:00:00', description: 'In consegna', provider_code: '2', stage: 'out_for_delivery', stage_source: 'wording:language' }]);
  });

  it('reads no results as not found only when the operator’s records were read, and a mailing without dated steps as no history', () => {
    expect(() => parseSmartpostReply(missing, 'SPG0000000001')).toThrow(expect.objectContaining({ kind: 'not_found' }));
    // The tracker's answer for a tenant it does not know, or for an empty search.
    expect(() => parseSmartpostReply('{"ShowCopyright":1,"JudicialResult":"","Results":[]}', 'SPG0000000001')).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    expect(() => parseSmartpostReply(withSteps(), NUMBER)).toThrow(expect.objectContaining({ name: 'NoHistoryError' }));
    expect(() => parseSmartpostReply(withSteps(step({ Date: '1970-01-01 01:00:00' }), step({ Date: null }), step({ State: '' })), NUMBER))
      .toThrow(expect.objectContaining({ name: 'NoHistoryError' }));
  });

  it('refuses replies it cannot read', () => {
    for (const body of ['<html></html>', '[]', '{}', JSON.stringify({ ...reply, Results: {} }), JSON.stringify({ ...reply, Results: ['x'] }),
      withSteps(step({ Date: '04/03/2026 11:00' })), withSteps(step({ Date: '2026-02-30 11:00:00' })), withSteps(step({ Fase: 'consegnato' }))]) {
      expect(() => parseSmartpostReply(body, NUMBER), body.slice(0, 60)).toThrow(expect.objectContaining({ kind: 'schema' }));
    }
  });

  it('posts the barcode with Smartpost’s tenant as the tracking module does, and reads HTTP failures apart', async () => {
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async () => new Response(missing, { status: 200 }));
    const tracker = adapter(environment(fetcher));
    await expect(tracker.track({ number: 'spg 0000 000 001' })).rejects.toMatchObject({ kind: 'not_found' });
    await expect(tracker.recognize!('SPG0000000001')).resolves.toEqual({ known: false });
    const [url, init] = fetcher.mock.calls[0]!;
    expect(String(url)).toBe(LOOKUP);
    expect(init).toMatchObject({ method: 'POST' });
    expect(Object.fromEntries(new URLSearchParams(String(init!.body)))).toEqual({ search: 'SPG0000000001', domain: 'smartpostgenova', public: '0' });
    const answered = vi.fn<typeof fetch>().mockImplementation(async () => new Response(found, { status: 200 }));
    await expect(adapter(environment(answered)).recognize!(NUMBER)).resolves.toMatchObject({ known: true });
    fetcher.mockClear();
    for (const number of ['SPG/0000001', 'ABCDEFGH', 'SP1', 'S'.repeat(40) + '1']) {
      await expect(tracker.track({ number }), number).rejects.toMatchObject({ kind: 'invalid_input' });
    }
    expect(fetcher).not.toHaveBeenCalled();
    const throttled = vi.fn<typeof fetch>().mockResolvedValue(new Response('', { status: 429 }));
    await expect(adapter(environment(throttled)).track({ number: NUMBER })).rejects.toMatchObject({ kind: 'rate_limited' });
    for (const status of [302, 404]) {
      const moved = vi.fn<typeof fetch>().mockResolvedValue(new Response('', { status }));
      await expect(adapter(environment(moved)).track({ number: NUMBER }), String(status)).rejects.toMatchObject({ kind: 'transport' });
    }
  });
});
