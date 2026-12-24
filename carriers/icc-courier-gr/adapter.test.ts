import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { carrierIdFromName } from '../../core/catalog/hints.js';
import { detectCarrierMatch } from '../../core/detection/index.js';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { viewerText } from '../../testing/viewerText.js';
import { adapter, IccCourierTracker, normalizeIccCourierNumber, parseIccCourierReply } from './adapter.js';

const fixture = (name: string) => readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8');
// A made-up number; the not-found reply is the tracker's own for it, the found one is synthetic.
const UNKNOWN = 'ICC0000000001';
const FOUND = JSON.parse(fixture('found.json')) as Record<string, unknown>;
const NOT_FOUND = fixture('not-found.json');
const reply = (body: string, status = 200) => new Response(body, { status, headers: { 'Content-Type': 'application/json' } });
const environment = (fetcher: typeof fetch) => ({ fetcher, recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });
const voucher = (extra: Record<string, unknown> = {}) => JSON.stringify({ ...FOUND, ...extra });
const row = (datetime: string, description: string, descriptionId = '') => ({ datetime, description, descriptionId, checkpoint: '' });

describe('ICC Courier', () => {
  it('takes the firm’s names and claims no shape', () => {
    expect(carrierIdFromName('ICC Courier')).toBe('icc-courier-gr');
    expect(detectCarrierMatch(UNKNOWN).candidates ?? []).not.toContain('icc-courier-gr');
  });

  it('asks the lookup the tracking page asks and reads its 404 as not found', async () => {
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async () => reply(NOT_FOUND, 404));
    await expect(adapter(environment(fetcher)).track({ number: ` ${UNKNOWN.toLowerCase()} ` })).rejects.toMatchObject({ kind: 'not_found' });
    expect(String(fetcher.mock.calls[0]![0])).toBe(`https://icccourier.gr/api/voucher/search?voucher=${UNKNOWN}`);
    expect(fetcher.mock.calls[0]![1]).toMatchObject({ method: 'GET', redirect: 'manual' });
  });

  it('reads the checkpoints newest first on Athens’ wall clock, a repeated row once, with who signed and the note', async () => {
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async () => reply(voucher()));
    const result = await adapter(environment(fetcher)).track({ number: UNKNOWN });
    expect(result.events!.map((event) => [event.local_time, event.provider_code, event.description, event.location, event.stage])).toEqual([
      ['2026-11-19T13:22:00', '5', 'ΠΑΡΑΔΟΘΗΚΕ', 'ΠΕΙΡΑΙΑΣ', 'delivered'],
      // The page hides the time of an ICC row with description id 4. Ids the script does not name take the shared wording rules.
      ['2026-11-19', '4', 'ΣΕ ΔΙΑΝΟΜΗ', 'ΡΕΝΤΗΣ', undefined],
      ['2026-11-18T09:40:00', '1', 'ΠΑΡΑΛΑΒΗ ΑΠΟΣΤΟΛΗΣ', 'ΡΕΝΤΗΣ', undefined],
      ['2026-11-17T18:05:00', '27', 'ΔΗΜΙΟΥΡΓΙΑ ΑΠΟΣΤΟΛΗΣ', 'ΑΘΗΝΑ', 'registered'],
    ]);
    expect(result).toMatchObject({ signed_by: 'Π. ΠΑΡΑΛΗΠΤΗΣ', delivery_note: 'ΣΤΗΝ ΠΟΡΤΑ' });
    expect(viewerText(result)).not.toMatch(/ΠΑΡΑΛΗΠΤΗΣ|ΣΤΗΝ ΠΟΡΤΑ/);
    expect(result).toMatchObject({ status: 'delivered', current_stage: 'delivered', provider_code: '5', last_update: null,
      last_update_local: '2026-11-19T13:22:00' });
    expect(result).not.toHaveProperty('delivery_carrier');
  });

  it('names the courier a voucher is handed to, and reads an order of one voucher as that voucher', () => {
    const handed = parseIccCourierReply(voucher({ provider: 'acs', rows: [row('2026-11-18 09:40:10', 'ΠΑΡΑΛΑΒΗ ΑΠΟΣΤΟΛΗΣ'),
      row('2026-11-18 16:00', 'ΠΑΡΑΔΟΣΗ ΣΕ ΣΥΝΕΡΓΑΤΗ', '29')] }));
    expect(handed).toMatchObject({ delivery_carrier: 'acs-courier', status: 'in_transit', last_update_local: '2026-11-18T16:00:00' });
    expect(handed.events!.at(-1)).toMatchObject({ local_time: '2026-11-18T09:40:10' });
    const order = parseIccCourierReply(voucher({ rows: [], provider: undefined, orderGroups: [{ voucher: 'ICC0000000002', provider: 'kronos',
      rows: [row('18.11.2026 10:00', 'ΠΑΡΑΛΑΒΗ ΑΠΟΣΤΟΛΗΣ')] }] }));
    expect(order).toMatchObject({ delivery_carrier: 'kronos-express', last_update_local: '2026-11-18T10:00:00' });
    expect(() => parseIccCourierReply(voucher({ rows: [], orderGroups: [{ voucher: 'A1', rows: [] }, { voucher: 'A2', rows: [] }] })))
      .toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    expect(() => parseIccCourierReply(voucher({ rows: [] }))).toThrow(expect.objectContaining({ name: 'NoHistoryError' }));
  });

  it('never reads a malformed or challenged reply as not found', () => {
    const read = (body: string) => () => parseIccCourierReply(body);
    expect(read('{"message":"Something went wrong"}')).toThrow(expect.objectContaining({ kind: 'schema' }));
    expect(read('{}')).toThrow(expect.objectContaining({ kind: 'schema' }));
    expect(read(voucher({ rows: null }))).toThrow(expect.objectContaining({ kind: 'schema' }));
    expect(read(voucher({ provider: 'dhl' }))).toThrow(expect.objectContaining({ kind: 'schema' }));
    expect(read(voucher({ rows: [row('yesterday', 'ΠΑΡΑΛΑΒΗ')] }))).toThrow(expect.objectContaining({ kind: 'schema' }));
    expect(read(voucher({ rows: [row('30/02/2026 10:00', 'ΠΑΡΑΛΑΒΗ')] }))).toThrow(expect.objectContaining({ kind: 'schema' }));
    expect(read('<html><title>Just a moment...</title></html>')).toThrow(expect.objectContaining({ kind: 'challenge' }));
    expect(read('<html><h1>502 Bad Gateway</h1></html>')).toThrow(expect.objectContaining({ kind: 'schema' }));
  });

  it('reads another status as the tracker being unavailable, and sends nothing for a bad number', async () => {
    const failing = vi.fn<typeof fetch>().mockImplementation(async () => reply('<html>Not Found</html>', 404));
    await expect(new IccCourierTracker({ fetcher: failing }).fetch(UNKNOWN, { budgetMs: 5000 })).rejects.toMatchObject({ kind: 'transport' });
    const unused = vi.fn<typeof fetch>();
    for (const number of ['I1', 'ICC/0001', 'ABCDEFG', '1'.repeat(41)]) {
      await expect(adapter(environment(unused)).track({ number }), number).rejects.toMatchObject({ kind: 'invalid_input' });
    }
    expect(unused).not.toHaveBeenCalled();
    expect(normalizeIccCourierNumber('icc 0000000001')).toBe(UNKNOWN);
  });
});
