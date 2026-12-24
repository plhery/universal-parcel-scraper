import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { carrierIdFromName } from '../../core/catalog/hints.js';
import { statusMapAnswer } from '../../core/catalog/statusMaps.js';
import { detectCarrierMatch } from '../../core/detection/index.js';
import { normalizeStatusWording } from '../../core/status/statusMap.js';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { viewerText } from '../../testing/viewerText.js';
import { adapter, NCS_CARD_LOOKUP, NCS_CARD_PAGE, NCS_GENERAL_PAGE, ncsGeneralLookup, ncsStage, NcsTracker, normalizeNcsNumber, parseNcsCardReply,
  parseNcsGeneralReply } from './adapter.js';
import { statusMap } from './status.js';
import statuses from './statuses.json' with { type: 'json' };

const fixture = (name: string) => readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8');
const DELIVERED = '831304377730';
const RETURNED = '831323717419';
const json = (body: string, status = 200) => () => new Response(body, { status, headers: { 'Content-Type': 'application/json' } });
const environment = (fetcher: typeof fetch) => ({ fetcher, recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });
const row = (more: Record<string, unknown> = {}) => ({ AWB: '831300000000', ReferenceNumber: 'EXAMPLE REFERENCE', Status: 'OK',
  TimeStamp: '2026-02-01 10:00:00', ShipperName: 'EXAMPLE BANK', RelationName: 'Example Relation', Recipient: 'Example Person', CourierName: 'NCS',
  ReasonCode: '', ReasonNote: '', Comment: 'Success', Description: 'Kiriman berhasil diterima oleh penerima.', Station: 'KOTA EXAMPLE',
  Signature: 'https://example.com/signature.png', Photo: 'https://example.com/photo.png', Latitude: '-6.0000001', Longitude: '106.0000001', ...more });
const reply = (rows: unknown) => JSON.stringify({ code: 200, status: true, message: 'Success', data: rows });
const found = (body: string, number: string) => {
  const answer = parseNcsCardReply(body, number);
  if (!answer.found) throw new Error('expected a parcel');
  return answer.found;
};

describe('NCS card tracker replies', () => {
  it("reads the public delivery's row with its station and the bank that sent the card", () => {
    expect(found(fixture('delivered.json'), DELIVERED)).toEqual({ status: 'delivered', current_stage: 'delivered', current_stage_source: 'carrier_map',
      last_status_text: 'Kiriman berhasil diterima oleh penerima.', last_update: null, last_update_local: '2025-09-22T16:37:00', expected_delivery: null,
      destination_country: 'ID', sender_name: 'BANK MAYAPADA INTERNASIONAL (PUSAT)', events: [{ local_time: '2025-09-22T16:37:00', description: 'Kiriman berhasil diterima oleh penerima.',
        location: 'KAB. SUMENEP', provider_code: 'OK', stage: 'delivered', stage_source: 'carrier_map' }] });
  });

  it('reads the example return newest first, with its reason, and the pickup by its day', () => {
    const result = found(fixture('returned.json'), RETURNED);
    expect(result.events).toEqual([
      { local_time: '2026-04-19T12:56:00', description: 'Kiriman dikembalikan ke pengirim karena alasan tertentu. (Nama Tidak Dikenal)',
        location: 'KAB. BANGKA', provider_code: 'RT', stage: 'returned', stage_source: 'carrier_map' },
      { local_time: '2026-04-18T18:36:13', description: 'Data kiriman diinput ke dalam sistem utama.', location: 'KOTA ADM JAKARTA BARAT',
        provider_code: 'DE', stage: 'accepted', stage_source: 'carrier_map' },
      { local_time: '2026-04-17', description: 'Pengambilan kiriman dilakukan oleh kurir.', location: 'KOTA ADM JAKARTA BARAT', provider_code: 'PU',
        stage: 'accepted', stage_source: 'carrier_map' },
    ]);
    expect(result).toMatchObject({ status: 'exception', current_stage: 'returned', last_update_local: '2026-04-19T12:56:00' });
  });

  it("reads who took the card, and never the bank's reference, their relation, the signature, the photo or the coordinates", () => {
    const result = found(reply([row(), row({ Status: 'OD', TimeStamp: '2026-02-01 08:00:00', Comment: 'On Delivery', Description: '' })]), '831300000000');
    expect(result.events!.map(({ local_time, description, stage }) => [local_time, description, stage])).toEqual([
      ['2026-02-01T10:00:00', 'Kiriman berhasil diterima oleh penerima.', 'delivered'],
      ['2026-02-01T08:00:00', 'On Delivery', 'out_for_delivery'],
    ]);
    expect(result).toMatchObject({ sender_name: 'EXAMPLE BANK', signed_by: 'Example Person' });
    expect(JSON.stringify(result)).not.toMatch(/EXAMPLE REFERENCE|Example Relation|example\.com|-6\.0|106\.0/);
    expect(viewerText(result)).not.toMatch(/Example Person/);
    const refused = found(reply([row({ Status: 'UN', ReasonNote: 'Alamat Tidak Lengkap' })]), '831300000000');
    expect(refused).not.toHaveProperty('signed_by');
  });

  it('shows a reason only on a failed delivery or a return, and keeps a status the map does not know without a stage', () => {
    const result = found(reply([
      row({ Status: 'XX', TimeStamp: '2026-02-03 09:00:00', Comment: 'Example', Description: 'Example status.', ReasonNote: 'Example note' }),
      row({ Status: 'UN', TimeStamp: '2026-02-02 09:00:00', Comment: 'Undelivered', Description: 'Kiriman gagal diantar.', ReasonNote: 'Alamat Tidak Lengkap' }),
      row({ Status: 'DE', TimeStamp: '2026-02-01 09:00:00', Description: '', Comment: '-' }),
    ]), '831300000000');
    expect(result.events!.map(({ description, stage }) => [description, stage])).toEqual([
      ['Example status.', undefined],
      ['Kiriman gagal diantar. (Alamat Tidak Lengkap)', 'failed_attempt'],
    ]);
    expect(result).toMatchObject({ status: 'exception', current_stage: 'failed_attempt', last_status_text: 'Example status.' });
  });

  it('reads a miss as no parcel, and other replies as inconclusive, schema errors or bot checks', () => {
    expect(parseNcsCardReply(fixture('not-found.json'), RETURNED)).toEqual({ found: null });
    expect(parseNcsCardReply(reply([]), RETURNED)).toEqual({ found: null });
    expect(() => parseNcsCardReply(fixture('returned.json'), DELIVERED)).toThrow(expect.objectContaining({ kind: 'indeterminate', message: expect.stringMatching(/another waybill/) }));
    expect(() => parseNcsCardReply(JSON.stringify({ code: 500, status: false, message: 'Example error' }), RETURNED)).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    expect(() => parseNcsCardReply('<html><title>Just a moment...</title></html>', RETURNED)).toThrow(expect.objectContaining({ kind: 'challenge' }));
    for (const body of ['<html></html>', '[]', '{}', JSON.stringify({ code: 200, status: true }), reply({}), reply(['x']),
      reply(Array.from({ length: 201 }, () => row())), reply([row({ TimeStamp: 'soon' })]), reply([row({ TimeStamp: '2026-02-30 10:00:00' })]),
      reply([row({ TimeStamp: '01-02-2026 10:00' })]), reply([row({ Description: '', Comment: '' })])]) {
      expect(() => parseNcsCardReply(body, '831300000000'), body.slice(0, 80)).toThrow(expect.objectContaining({ kind: 'schema' }));
    }
  });

  it("reads the general tracker's miss as not found, and its refusal or its own parcel as inconclusive", () => {
    expect(() => parseNcsGeneralReply(fixture('general-not-found.json'))).toThrow(expect.objectContaining({ kind: 'not_found' }));
    expect(() => parseNcsGeneralReply(JSON.stringify({ code: '451', message: 'Example' }))).toThrow(expect.objectContaining({ kind: 'indeterminate',
      message: expect.stringMatching(/business waybills/) }));
    expect(() => parseNcsGeneralReply(JSON.stringify({ detailStatus: [{ Status: 'OK' }] }))).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    expect(() => parseNcsGeneralReply('<html></html>')).toThrow(expect.objectContaining({ kind: 'schema' }));
  });

  it('takes 8 to 30 letters and digits, upper-cased', () => {
    expect(normalizeNcsNumber(' 8313 2371 7419 ')).toBe(RETURNED);
    expect(normalizeNcsNumber('ncs230327007721s')).toBe('NCS230327007721S');
    for (const other of ['', '1234567', 'A'.repeat(31), `${RETURNED},${DELIVERED}`]) {
      expect(() => normalizeNcsNumber(other), other).toThrow(expect.objectContaining({ kind: 'invalid_input' }));
    }
  });

  it('takes the firm’s names and claims no shape', () => {
    expect(carrierIdFromName('NCS Kurir')).toBe('ncs-courier');
    expect(detectCarrierMatch(RETURNED).candidates ?? []).not.toContain('ncs-courier');
  });
});

describe('NCS tracker', () => {
  const tracker = (card: () => Response, general: () => Response = json(fixture('general-not-found.json'))) => {
    const fetcher = vi.fn<typeof fetch>(async (url, init) => {
      const headers = new Headers(init?.headers);
      if (String(url) === NCS_CARD_LOOKUP) {
        expect([init?.method, init?.body, headers.get('content-type'), headers.get('referer')])
          .toEqual(['POST', JSON.stringify({ Awb: RETURNED }), 'application/json', NCS_CARD_PAGE]);
        return card();
      }
      expect([String(url), init?.method, headers.get('referer')]).toEqual([`https://ncskurir.com/ncskurir/home/ajaxTracking?awb=${RETURNED}`, 'GET', NCS_GENERAL_PAGE]);
      return general();
    });
    return { fetcher, tracker: new NcsTracker({ fetcher, recorder: NOOP_RECORDER }) };
  };

  it('asks the card tracker as its page does, then the general tracker only when the card tracker misses', async () => {
    expect(ncsGeneralLookup(RETURNED)).toBe(`https://ncskurir.com/ncskurir/home/ajaxTracking?awb=${RETURNED}`);
    const hit = tracker(json(fixture('returned.json')));
    await expect(hit.tracker.fetch(RETURNED)).resolves.toMatchObject({ current_stage: 'returned' });
    expect(hit.fetcher).toHaveBeenCalledTimes(1);
    const miss = tracker(json(fixture('not-found.json')));
    await expect(miss.tracker.fetch(RETURNED)).rejects.toMatchObject({ kind: 'not_found' });
    expect(miss.fetcher).toHaveBeenCalledTimes(2);
    await expect(tracker(json(fixture('not-found.json')), json(JSON.stringify({ code: '451', message: 'Example' }))).tracker.fetch(RETURNED))
      .rejects.toMatchObject({ kind: 'indeterminate' });
    const { fetcher } = tracker(json(fixture('returned.json')));
    await expect(adapter(environment(fetcher)).track({ number: RETURNED })).resolves.toMatchObject({ current_stage: 'returned' });
  });

  it('reads moved routes, refusals, limits, bot checks and outages as such', async () => {
    const cases: [() => Response, string][] = [
      [() => new Response('', { status: 301, headers: { Location: 'https://ncskurir.com/' } }), 'transport'],
      [json('', 404), 'transport'],
      [json('', 403), 'challenge'],
      [() => new Response('', { status: 429, headers: { 'Retry-After': '30' } }), 'rate_limited'],
      [json('', 500), 'indeterminate'],
      [json('', 503), 'maintenance'],
      [json('<html><head><title>Just a moment...</title></head></html>'), 'challenge'],
    ];
    for (const [answer, kind] of cases) {
      await expect(tracker(answer).tracker.fetch(RETURNED, { budgetMs: 2_000 }), kind).rejects.toMatchObject({ kind });
      await expect(tracker(json(fixture('not-found.json')), answer).tracker.fetch(RETURNED, { budgetMs: 2_000 }), `general ${kind}`)
        .rejects.toMatchObject({ kind });
    }
  });

  it('asks nothing for a number the trackers would not take', async () => {
    const { fetcher, tracker: ncs } = tracker(json(fixture('returned.json')));
    await expect(ncs.fetch('1234567')).rejects.toMatchObject({ kind: 'invalid_input' });
    expect(fetcher).not.toHaveBeenCalled();
  });
});

describe('NCS status map', () => {
  it('stages every status it lists, and the app reads it', () => {
    for (const entry of statuses.entries) {
      const code = 'code' in entry && entry.code ? entry.code : null;
      expect(statusMap.stage(code, normalizeStatusWording(entry.wording)), `${code ?? ''} ${entry.wording}`).toBe(entry.stage);
    }
    expect(ncsStage('RT')).toBe('returned');
    expect(statusMapAnswer({ carrier: 'ncs-courier', providerCode: 'DE', description: 'Data kiriman diinput ke dalam sistem utama.' }))
      .toEqual({ kind: 'mapped', stage: 'accepted' });
  });
});
