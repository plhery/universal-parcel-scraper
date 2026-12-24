import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { statusMapAnswer } from '../../core/catalog/statusMaps.js';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { adapter, LOOKUP } from './adapter.js';
import { normalizeEspoirerNumber, parseEspoirerReply } from './parser.js';
import { statusMap } from './status.js';
import statuses from './statuses.json' with { type: 'json' };

const fixture = (name: string) => readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8');
const found = fixture('found.json');
const missing = fixture('not-found.json');
const FOUND = 'E00000000025', UNKNOWN = 'E00000000017';
const READ_AT = Date.parse('2026-04-01T00:00:00Z');
const record = (JSON.parse(found) as { result: Record<string, unknown>[] }).result[0]!;
const withRecord = (changes: Record<string, unknown>) => JSON.stringify({ responseMetaData: null, errcode: 0, result: [{ ...record, ...changes }] });
const json = (body: string, init: ResponseInit = {}) => new Response(body, { ...init, headers: { 'Content-Type': 'application/json;charset=UTF-8' } });
const environment = (fetcher: typeof fetch) => ({ fetcher, recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });

describe('ESPOIRER numbers', () => {
  it('takes letters and digits without the separators the page strips', () => {
    expect(normalizeEspoirerNumber(' e0000-0000_025 ')).toBe(FOUND);
    for (const other of ['', 'E0001', 'E0000000002/5', 'E'.repeat(31)]) {
      expect(() => normalizeEspoirerNumber(other), other).toThrow('6 to 30 letters and digits');
    }
  });
});

describe('ESPOIRER replies', () => {
  it('reads the customs steps and the delivery rows newest first, by the page’s labels, without the hidden code', () => {
    const result = parseEspoirerReply(found, FOUND, READ_AT);
    expect(result.events!.map(({ local_time, description, provider_code, stage }) => [local_time, description, provider_code, stage])).toEqual([
      ['2026-03-11T11:47:22', '配達完了', '5007', 'delivered'],
      ['2026-03-11T09:11:08', '持ち出し', '5003', 'out_for_delivery'],
      ['2026-03-10T13:02:45', '配達失敗', '5008', 'failed_attempt'],
      ['2026-03-10T09:20:14', '持ち出し', '5003', 'out_for_delivery'],
      ['2026-03-10T08:05:31', '集荷', '5001', 'in_transit'],
      ['2026-03-09T15:40:00', '税関許可', '902', 'in_transit'],
      ['2026-03-09T10:12:00', '税関申告', '901', 'customs'],
    ]);
    expect(result).toMatchObject({ status: 'delivered', current_stage: 'delivered', provider_code: '5007', last_status_text: '配達完了',
      last_update: null, last_update_local: '2026-03-11T11:47:22', expected_delivery: null });
    expect(JSON.stringify(result)).not.toMatch(/Synthetic|000-0000/);
  });

  it('names the delivery company and its number once the parcel is handed over', () => {
    const handed = (shippingClub: unknown, trackingNo: unknown = '0000-0000-0000') => parseEspoirerReply(withRecord({ shippingClub, trackingNo }), FOUND, READ_AT);
    expect(handed('佐川急便')).toMatchObject({ delivery_carrier: 'sagawa', delivery_tracking_number: '000000000000' });
    expect(handed('クロネコヤマト')).toMatchObject({ delivery_carrier: 'yamato' });
    expect(handed('JP Post')).toMatchObject({ delivery_carrier: 'japan-post' });
    // ESPOIRER's own service, a company the page does not know, and a record whose number is still ESPOIRER's.
    for (const result of [handed('ESP'), handed('constructor'), handed(null), handed('佐川急便', FOUND), handed('佐川急便', null)]) {
      expect(result).not.toHaveProperty('delivery_carrier');
      expect(result).not.toHaveProperty('delivery_tracking_number');
    }
  });

  it('reads an export line’s steps, leaves out an estimate still ahead and reads milliseconds and offsets as instants', () => {
    const result = parseEspoirerReply(withRecord({ inOutType: '1', shipmentRegistered: Date.parse('2026-03-01T02:00:00Z'),
      shipmentReceived: '2026-03-02T10:00:00+09:00', decl: '2026-03-03 09:00:00', iid: null, estimatedDepartureTime: '2026-05-01 00:00:00',
      estimatedArrivalTime: Date.parse('2026-05-02T00:00:00Z'), orderTrackVoList: [] }), FOUND, READ_AT);
    expect(result.events!.map((event) => [event.provider_code, event.time ?? event.local_time])).toEqual([
      ['923', '2026-03-03T09:00:00'], ['922', '2026-03-02T01:00:00.000Z'], ['921', '2026-03-01T02:00:00.000Z'],
    ]);
    expect(result).toMatchObject({ current_stage: 'in_transit', last_status_text: '輸出通関手続き中' });
  });

  it('reads an empty result as not found, and a record without dated steps as no history', () => {
    expect(() => parseEspoirerReply(missing, UNKNOWN)).toThrow(expect.objectContaining({ kind: 'not_found' }));
    expect(() => parseEspoirerReply(withRecord({ decl: null, iid: null, orderTrackVoList: null }), FOUND))
      .toThrow(expect.objectContaining({ name: 'NoHistoryError' }));
    expect(() => parseEspoirerReply(withRecord({ decl: null, iid: null, orderTrackVoList: [{ orderTrackType: 5, createTime: '2026-03-10 13:30:00' }] }), FOUND))
      .toThrow(expect.objectContaining({ name: 'NoHistoryError' }));
  });

  it('keeps a failed lookup and another number’s record apart from a missing parcel', () => {
    for (const body of [JSON.stringify({ errcode: 999999, errmsg: 'system error,try again later', data: null }), withRecord({ hawbNo: 'E00000000033', trackingNo: 'E00000000033' })]) {
      expect(() => parseEspoirerReply(body, FOUND), body.slice(0, 80)).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    }
    expect(parseEspoirerReply(withRecord({ hawbNo: 'E00000000033', trackingNo: FOUND }), FOUND, READ_AT)).toMatchObject({ current_stage: 'delivered' });
  });

  it('refuses replies it cannot read', () => {
    for (const body of ['<html></html>', '[]', JSON.stringify({ errcode: 0, result: {} }), withRecord({ orderTrackVoList: {} }), withRecord({ orderTrackVoList: ['x'] }),
      withRecord({ orderTrackVoList: [{ orderTrackType: 'x', createTime: '2026-03-10 08:05:31' }] }),
      withRecord({ orderTrackVoList: [{ orderTrackType: 5003, createTime: '2026/03/10 08:05' }] }), withRecord({ decl: '2026-02-30 10:00:00' })]) {
      expect(() => parseEspoirerReply(body, FOUND, READ_AT), body.slice(0, 80)).toThrow(expect.objectContaining({ kind: 'schema' }));
    }
  });
});

describe('ESPOIRER tracking adapter', () => {
  it('posts the number alone, as the page posts its list', async () => {
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async () => json(missing));
    const tracker = adapter(environment(fetcher));
    await expect(tracker.track({ number: ' e0000-0000-017 ' })).rejects.toMatchObject({ kind: 'not_found' });
    await expect(tracker.recognize!(UNKNOWN)).resolves.toEqual({ known: false });
    const [url, init] = fetcher.mock.calls[0]!;
    expect(String(url)).toBe(LOOKUP);
    expect(init).toMatchObject({ method: 'POST', redirect: 'manual', body: JSON.stringify({ hawbNoList: [UNKNOWN] }) });
    expect(tracker).toMatchObject({ id: 'espoirer', recordsSteps: true, steps: ['direct', 'retry'] });
    await expect(tracker.track({ number: 'E1' })).rejects.toMatchObject({ kind: 'invalid_input' });
  });

  it('keeps refusals, error pages and redirects apart from a missing parcel', async () => {
    const answer = async (response: () => Response) => adapter(environment(vi.fn<typeof fetch>().mockImplementation(async () => response())))
      .track({ number: FOUND }, { budgetMs: 2000 }).catch((error: unknown) => error);
    expect(await answer(() => json('{}', { status: 429 }))).toMatchObject({ kind: 'rate_limited' });
    expect(await answer(() => new Response(null, { status: 302, headers: { Location: 'https://espoirer.com/' } }))).toMatchObject({ kind: 'transport' });
    expect(await answer(() => new Response('<html>Request blocked</html>', { headers: { 'Content-Type': 'text/html' } }))).toMatchObject({ kind: 'schema' });
    expect(await answer(() => new Response('<title>502</title>', { status: 502, headers: { 'Content-Type': 'text/html' } }))).not.toMatchObject({ kind: 'not_found' });
    expect(await answer(() => json('{'))).toMatchObject({ kind: 'schema' });
  });
});

describe('ESPOIRER statuses', () => {
  it('maps each code of the tracking page', () => {
    for (const entry of statuses.entries) {
      expect(statusMap.stage(entry.code, entry.wording), entry.code).toBe(entry.stage);
      expect(statusMapAnswer({ carrier: 'espoirer', providerCode: entry.code, description: entry.wording })).toMatchObject({ kind: 'mapped', stage: entry.stage });
    }
    expect(statusMap.stage('4242', 'anything')).toBeUndefined();
  });
});
