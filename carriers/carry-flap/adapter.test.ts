import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { statusMapAnswer } from '../../core/catalog/statusMaps.js';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { adapter, LOOKUP } from './adapter.js';
import { normalizeCarryFlapNumber, parseCarryFlapReply } from './parser.js';
import { statusMap } from './status.js';
import statuses from './statuses.json' with { type: 'json' };

const fixture = (name: string) => readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8');
const found = fixture('found.json');
const missing = fixture('not-found.json');
const FOUND = '999900000025', UNKNOWN = '999900000017';
const withStatuses = (statusList: unknown, invoiceNo = FOUND) => JSON.stringify({ success: true, code: 200, msg: 'success', data: [{ invoiceNo, statusList }] });
const json = (body: string, init: ResponseInit = {}) => new Response(body, { ...init, headers: { 'Content-Type': 'application/json;charset=UTF-8' } });
const environment = (fetcher: typeof fetch) => ({ fetcher, recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });

describe('CARRY FLAP numbers', () => {
  it('takes half-width digits, as the page does', () => {
    expect(normalizeCarryFlapNumber(' 9999-0000-0025 ')).toBe(FOUND);
    expect(normalizeCarryFlapNumber('９９９９００００００２５')).toBe(FOUND);
    for (const other of ['', '12345', 'AB1000000017', '1'.repeat(21)]) {
      expect(() => normalizeCarryFlapNumber(other), other).toThrow('6 to 20 digits');
    }
  });
});

describe('CARRY FLAP replies', () => {
  it('reads the statuses the page shows, newest first, by the labels of its customer list', () => {
    const result = parseCarryFlapReply(found, FOUND);
    expect(result.events!.map(({ local_time, description, provider_code, location, stage }) => [local_time, description, provider_code, location, stage])).toEqual([
      ['2026-03-11T10:47:18', '配達完了', 'delivery_is_over', '岐阜', 'delivered'],
      ['2026-03-11T09:12:31', '配達中', 'hold_out', '岐阜', 'out_for_delivery'],
      ['2026-03-10T11:05:02', '不在（不在票投函）', 'absent_vote_letter', '岐阜', 'failed_attempt'],
      ['2026-03-10T08:31:55', '配達中', 'hold_out', '岐阜', 'out_for_delivery'],
      ['2026-03-09T17:42:10', '荷物受付', 'picked_up', '小牧', 'accepted'],
    ]);
    expect(result).toMatchObject({ status: 'delivered', current_stage: 'delivered', current_stage_source: 'carrier_map', provider_code: 'delivery_is_over',
      last_status_text: '配達完了', last_update: null, last_update_local: '2026-03-11T10:47:18', expected_delivery: null });
    expect(result.events!.every((event) => !event.time)).toBe(true);
  });

  it('keeps a repeated taken-back status, as the page does, and passes over leftover data', () => {
    const result = parseCarryFlapReply(withStatuses([
      { status: 'absent_vote_letter', createDatetime: '2026-03-10 11:05:02', officeShortName: '岐阜' },
      { status: 'absent_vote_letter', createDatetime: '2026-03-11 11:05:02', officeShortName: '岐阜' },
      { status: 'shipmentdata_del_omit', createDatetime: '2026-03-12 09:00:00', officeShortName: '' },
    ]), FOUND);
    expect(result.events!.map((event) => event.provider_code)).toEqual(['shipmentdata_del_omit', 'absent_vote_letter', 'absent_vote_letter']);
    expect(result).toMatchObject({ current_stage: 'failed_attempt', last_status_text: '削除漏れデータ' });
    expect(result.events![0]).not.toHaveProperty('location');
  });

  it('reads a row without statuses as not found, and only statuses the page hides as no history', () => {
    expect(() => parseCarryFlapReply(missing, UNKNOWN)).toThrow(expect.objectContaining({ kind: 'not_found' }));
    expect(() => parseCarryFlapReply(withStatuses([]), FOUND)).toThrow(expect.objectContaining({ kind: 'not_found' }));
    expect(() => parseCarryFlapReply(withStatuses([{ status: 'courier_check', createDatetime: '2026-03-10 18:20:00' }]), FOUND))
      .toThrow(expect.objectContaining({ name: 'NoHistoryError' }));
  });

  it('keeps failed lookups and other numbers’ rows apart from a missing parcel', () => {
    for (const body of [JSON.stringify({ success: false, code: 100012, msg: 'missing parameter' }), JSON.stringify({ success: true, code: 200, msg: 'no data' }).replace('"msg"', '"data":[],"msg"'),
      withStatuses(null, '999900000033'), withStatuses(null, 'abc')]) {
      expect(() => parseCarryFlapReply(body, UNKNOWN), body).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    }
  });

  it('refuses replies it cannot read', () => {
    for (const body of ['<html></html>', '[]', JSON.stringify({ success: true, code: 200, msg: 'no data' }), withStatuses({}), withStatuses(['x']),
      withStatuses([{ status: 'hold_out', createDatetime: '2026/03/10 08:31' }]), withStatuses([{ status: 'hold_out', createDatetime: '2026-02-30 08:31:00' }]),
      withStatuses([{ status: 'Hold Out!', createDatetime: '2026-03-10 08:31:00' }])]) {
      expect(() => parseCarryFlapReply(body, FOUND), body.slice(0, 80)).toThrow(expect.objectContaining({ kind: 'schema' }));
    }
  });
});

describe('CARRY FLAP tracking adapter', () => {
  it('asks the page’s service for the number alone, and binds the reply to it', async () => {
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async () => json(missing));
    const tracker = adapter(environment(fetcher));
    await expect(tracker.track({ number: ' 9999 0000 0017 ' })).rejects.toMatchObject({ kind: 'not_found' });
    await expect(tracker.recognize!(UNKNOWN)).resolves.toEqual({ known: false });
    const [url, init] = fetcher.mock.calls[0]!;
    expect(String(url)).toBe(`${LOOKUP}?invoiceNumbers=${UNKNOWN}`);
    expect(init).toMatchObject({ method: 'GET', redirect: 'manual', signal: expect.any(AbortSignal) });
    const answered = vi.fn<typeof fetch>().mockImplementation(async () => json(found));
    await expect(adapter(environment(answered)).recognize!(FOUND)).resolves.toMatchObject({ known: true });
    expect(tracker).toMatchObject({ id: 'carry-flap', recordsSteps: true, steps: ['direct', 'retry'] });
    await expect(tracker.track({ number: 'AB1000000017' })).rejects.toMatchObject({ kind: 'invalid_input' });
  });

  it('keeps refusals, error pages and redirects apart from a missing parcel', async () => {
    const answer = async (response: () => Response) => adapter(environment(vi.fn<typeof fetch>().mockImplementation(async () => response())))
      .track({ number: FOUND }, { budgetMs: 2000 }).catch((error: unknown) => error);
    expect(await answer(() => json('{}', { status: 429 }))).toMatchObject({ kind: 'rate_limited' });
    expect(await answer(() => new Response(null, { status: 302, headers: { Location: 'https://www.carry-flap.com/' } }))).toMatchObject({ kind: 'transport' });
    expect(await answer(() => new Response('<html>Just a moment</html>', { headers: { 'Content-Type': 'text/html' } }))).toMatchObject({ kind: 'schema' });
    expect(await answer(() => new Response('<title>502</title>', { status: 502, headers: { 'Content-Type': 'text/html' } }))).not.toMatchObject({ kind: 'not_found' });
    expect(await answer(() => json('{'))).toMatchObject({ kind: 'schema' });
  });
});

describe('CARRY FLAP statuses', () => {
  it('maps each status of the tracker’s customer list', () => {
    for (const entry of statuses.entries) {
      const stage = 'stage' in entry ? entry.stage : undefined;
      expect(statusMap.stage(entry.code, entry.wording), entry.code).toBe(stage);
      expect(statusMapAnswer({ carrier: 'carry-flap', providerCode: entry.code, description: entry.wording }))
        .toMatchObject(stage ? { kind: 'mapped', stage } : { kind: 'intentional_gap' });
    }
    expect(statusMap.stage('courier_check', 'anything')).toBeUndefined();
  });
});
