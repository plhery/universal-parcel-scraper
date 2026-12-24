import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { viewerText } from '../../testing/viewerText.js';
import { adapter, LOOKUP } from './adapter.js';
import { pallexRefusal, parsePallexReply } from './parser.js';
import { statusMap } from './status.js';

const fixture = (name: string) => readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8');
const found = fixture('found.json');
const missing = fixture('not-found.json');
const reply = JSON.parse(found);
const NUMBER = 'IT2026030001';
const withReply = (fields: Record<string, unknown>) => JSON.stringify({ ...reply, ...fields });
const withShipment = (fields: Record<string, unknown>) => withReply({ spedizione: { ...reply.spedizione, ...fields } });
const outcome = (fields: Record<string, unknown>) => ({ ...reply.esiti[0], ...fields });
const environment = (fetcher: typeof fetch) => ({ fetcher, recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });

describe('Pallex Italia', () => {
  it('reads the outcomes newest first at their wall clocks, once each, staged by their types, without notes, references or phones', () => {
    const result = parsePallexReply(found, ' it2026030001 ');
    expect(result.events!.map(({ local_time, location, description, provider_code, stage }) => [local_time, location, description, provider_code, stage])).toEqual([
      ['2026-03-13T08:05:41', 'EXAMPLE DEPOT', 'In Consegna', '700', 'out_for_delivery'],
      ['2026-03-12T22:40:00', 'EXAMPLE DEPOT', 'Presso Filiale di Consegna', '600', 'in_transit'],
      ['2026-03-11T21:15:00', 'HUB EXAMPLE', 'In Transito', '400', 'in_transit'],
      ['2026-03-11T16:30:00', 'ORIGIN DEPOT', 'Ritirata', '100', 'accepted'],
      ['2026-03-10T09:12:00', 'ORIGIN DEPOT', 'Inserita a sistema', '1', 'registered'],
    ]);
    expect(result).toMatchObject({ status: 'out_for_delivery', current_stage: 'out_for_delivery', current_stage_source: 'carrier_map',
      last_status_text: 'In Consegna', last_update: null, last_update_local: '2026-03-13T08:05:41', expected_delivery: '2026-03-13', weight_kg: 480 });
    expect(result.events!.every((event) => !event.time)).toBe(true);
    expect(JSON.stringify(result)).not.toMatch(/EXAMPLE-REFERENCE|EXAMPLE-DEPOT-CODE|000 0000000|Example note/);
    expect(result.receiver_address).toBe('EXAMPLE TOWN (XX)');
    expect(viewerText(result)).not.toContain('EXAMPLE TOWN');
  });

  it('takes the booked delivery day over the forecast, and none once delivered', () => {
    expect(parsePallexReply(withShipment({ prenotazioneConsegna: true, dataConsegnaPrenotata: '2026-03-16 00:00:00' }), NUMBER))
      .toMatchObject({ expected_delivery: '2026-03-16' });
    expect(parsePallexReply(withShipment({ prenotazioneConsegna: true }), NUMBER)).toMatchObject({ expected_delivery: null });
    expect(parsePallexReply(withShipment({ dataConsegnaEffettiva: '2026-03-13 11:00:00' }), NUMBER)).toMatchObject({ expected_delivery: null });
    const delivered = withReply({ esiti: [outcome({ dataEsito: '2026-03-13 11:20:00', descrizioneEsito: 'Consegnata', idTipologiaEsito: 999, esitoChiusura: true }), ...reply.esiti] });
    expect(parsePallexReply(delivered, NUMBER)).toMatchObject({ status: 'delivered', current_stage: 'delivered', expected_delivery: null });
    const failed = withReply({ esiti: [outcome({ dataEsito: '2026-03-13 11:20:00', descrizioneEsito: 'Non Consegnata', idTipologiaEsito: 800, esitoChiusura: true }), ...reply.esiti] });
    expect(parsePallexReply(failed, NUMBER)).toMatchObject({ current_stage: 'failed_attempt' });
    // An outcome without a type is read by the progress bar's step names, then by the shared rules.
    const untyped = withReply({ esiti: [outcome({ idTipologiaEsito: null, descrizioneEsito: 'In Giacenza' })] });
    expect(parsePallexReply(untyped, NUMBER).events![0]).toMatchObject({ stage: 'exception', stage_source: 'carrier_map' });
    expect(parsePallexReply(untyped, NUMBER).events![0]).not.toHaveProperty('provider_code');
    expect(statusMap.stage('997', 'consegnata con riserva')).toBe('delivered');
    expect(statusMap.stage(null, 'presso filiale di consegna')).toBe('in_transit');
  });

  it('reads the not-found message for the number as not found, for another number as inconclusive, and other failures as an unavailable tracker', () => {
    expect(pallexRefusal(500, missing, 'IT0000000001')).toMatchObject({ kind: 'not_found' });
    expect(pallexRefusal(500, missing, 'IT0000000002')).toMatchObject({ kind: 'indeterminate' });
    expect(pallexRefusal(500, JSON.stringify({ success: false, code: 0, message: 'Errore interno' }), 'IT0000000001')).toMatchObject({ kind: 'transport' });
    expect(pallexRefusal(500, '<html>Server Error</html>', 'IT0000000001')).toMatchObject({ kind: 'transport' });
    expect(pallexRefusal(404, missing, 'IT0000000001')).toMatchObject({ kind: 'transport' });
  });

  it('reads a consignment without outcomes as no history, and an empty reply or another number as inconclusive', () => {
    expect(() => parsePallexReply(withReply({ esiti: [] }), NUMBER)).toThrow(expect.objectContaining({ name: 'NoHistoryError', reason: 'listed' }));
    expect(() => parsePallexReply('null', NUMBER)).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    expect(() => parsePallexReply(found, 'IT2026030002')).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
  });

  it('refuses a browser check and replies it cannot read', () => {
    expect(() => parsePallexReply('<html><title>Just a moment...</title></html>', NUMBER)).toThrow(expect.objectContaining({ kind: 'challenge' }));
    for (const body of ['<html></html>', '[]', '{}', withReply({ esiti: {} }), withReply({ esiti: ['x'] }), withReply({ spedizione: null }),
      withReply({ esiti: [outcome({ dataEsito: '13/03/2026 08:05' })] }), withReply({ esiti: [outcome({ dataEsito: '2026-02-30 08:05:00' })] }),
      withReply({ esiti: [outcome({ idTipologiaEsito: '700' })] })]) {
      expect(() => parsePallexReply(body, NUMBER), body.slice(0, 60)).toThrow(expect.objectContaining({ kind: 'schema' }));
    }
  });

  it('asks for the number alone as the tracking page does, and reads a throttle and another HTTP answer apart', async () => {
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async () => new Response(missing, { status: 500, headers: { 'Content-Type': 'application/json' } }));
    const tracker = adapter(environment(fetcher));
    await expect(tracker.track({ number: 'it 0000 000001' })).rejects.toMatchObject({ kind: 'not_found' });
    await expect(tracker.recognize!('IT0000000001')).resolves.toEqual({ known: false });
    expect(String(fetcher.mock.calls[0]![0])).toBe(`${LOOKUP}IT0000000001?format=json`);
    const answered = vi.fn<typeof fetch>().mockImplementation(async () => new Response(found, { status: 200 }));
    await expect(adapter(environment(answered)).recognize!(NUMBER)).resolves.toMatchObject({ known: true });
    for (const number of ['IT123', 'c12_rREF', 'IT20260300011', 'DE2026030001']) {
      await expect(tracker.track({ number }), number).rejects.toMatchObject({ kind: 'invalid_input' });
    }
    const throttled = vi.fn<typeof fetch>().mockResolvedValue(new Response('', { status: 429 }));
    await expect(adapter(environment(throttled)).track({ number: NUMBER })).rejects.toMatchObject({ kind: 'rate_limited' });
    const moved = vi.fn<typeof fetch>().mockResolvedValue(new Response('', { status: 302, headers: { Location: '/login' } }));
    await expect(adapter(environment(moved)).track({ number: NUMBER })).rejects.toMatchObject({ kind: 'transport' });
  });
});
