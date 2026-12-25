import { describe, expect, it, vi } from 'vitest';
import delivered from './fixtures/delivered.json' with { type: 'json' };
import older from './fixtures/older.json' with { type: 'json' };
import outbound from './fixtures/outbound.json' with { type: 'json' };
import { recognitionAskedCarriers } from '../../core/catalog/recognition.js';
import { statusMapAnswer } from '../../core/catalog/statusMaps.js';
import { detectCarrierMatch, parseTrackingInput } from '../../core/detection/index.js';
import { normalizeStatusWording } from '../../core/status/statusMap.js';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { TrawlClient } from '../../core/transport/trawl.js';
import { adapter, posIndonesiaPageUrl, PosIndonesiaTracker } from './adapter.js';
import { normalizePosIndonesiaNumber, parsePosIndonesia, posIndonesiaWording } from './parser.js';
import { posIndonesiaStage, statusMap } from './status.js';
import statuses from './statuses.json' with { type: 'json' };
import { viewerText } from '../../testing/viewerText.js';

const NUMBER = delivered.receiptId;
const PAGE = posIndonesiaPageUrl(NUMBER);
const capture = (data: unknown = delivered, extra: Record<string, unknown> = {}) => ({ url: PAGE, status: 200, trackingNumberSubmitted: NUMBER,
  headers: {}, body: JSON.stringify(data), ...extra });
function harness(rows: unknown[] = [capture()], reason = 'pos-indonesia-reply', statusCode = 200, url = PAGE) {
  const fetcher = vi.fn<typeof fetch>().mockImplementation(async () => new Response(JSON.stringify({ url, html: '', statusCode,
    tier: 3, cookies: [], capturedResponses: rows, timings: [{ tier: 3, reason }] }), { headers: { 'content-type': 'application/json' } }));
  const environment = { fetcher, recorder: NOOP_RECORDER, env: {}, browserExecutablePath: null, trawl: new TrawlClient('https://trawl.invalid') };
  return { fetcher, environment, tracker: new PosIndonesiaTracker(environment) };
}
const rows = (result: ReturnType<typeof parsePosIndonesia>) =>
  result.events!.map(event => [event.local_time, event.provider_code ?? null, event.stage ?? null, event.location ?? null]);
const shipment = (journey: unknown, extra: Record<string, unknown> = {}) => ({ ...delivered, journey, ...extra });

describe('Pos Indonesia tracker', () => {
  it('reads an item from abroad to its delivery, newest first on the offices’ wall clocks, with who took it', () => {
    const result = parsePosIndonesia(delivered, NUMBER);
    expect(result).toEqual(expect.objectContaining({ status: 'delivered', current_stage: 'delivered', current_stage_source: 'carrier_map',
      last_status_text: 'Delivered | Paket telah diterima oleh ( adi ) - ( DITERIMA REKAN KERJA )', last_update: null,
      last_update_local: '2026-10-09T10:13:50', expected_delivery: null, service_name: 'EPacket', signed_by: 'adi' }));
    expect(result.events).toHaveLength(11);
    expect(rows(result).slice(0, 3)).toEqual([
      ['2026-10-09T10:13:50', 'Delivered', 'delivered', null],
      ['2026-10-09T09:11:41', 'On Delivery', 'out_for_delivery', null],
      ['2026-10-08T15:39:48', 'On Shipping', 'in_transit', 'Hub DENPASAR SELATAN']]);
    // The incoming international office receives it two seconds after the exchange office's first scan.
    expect(rows(result).slice(-2)).toEqual([
      ['2026-10-06T13:50:59', 'Accepted at Post Office', 'in_transit', 'Cabang INCOMING LUAR NEGERI'],
      ['2026-10-06T13:50:57', 'On Shipping', 'in_transit', 'Hub IPC JAKARTA, 10900']]);
    expect(result.events!.every(event => !event.time && event.description?.includes(' | '))).toBe(true);
  });

  it('reads an item sent abroad to the exchange office, its offices with their postcodes', () => {
    const result = parsePosIndonesia(outbound, outbound.receiptId);
    expect(result).toMatchObject({ status: 'in_transit', current_stage: 'in_transit', service_name: 'EPacket',
      last_status_text: 'On Shipping | Paket diproses di Hub IPC JAKARTA KTSH 19000', last_update_local: '2025-10-28T09:52:28' });
    expect(result).not.toHaveProperty('signed_by');
    expect(rows(result).at(-1)).toEqual(['2025-10-26T18:38:31', 'Accepted at Post Office', 'in_transit', 'Cabang KOTA ADM. JAKARTA SELATAN']);
    expect(rows(result).at(2)).toEqual(['2025-10-28T00:19:08', 'On Shipping', 'in_transit', 'Hub JAKARTASOEKARNOHATTA, 19400']);
  });

  it('gives the recipient as the page masks them, and only to the parcel’s owner', () => {
    const masked = { receiverName: 'J*** E******', receiverAddress: 'JL. CONTOH ***, JAKARTA' };
    const result = parsePosIndonesia({ ...outbound, ...masked }, outbound.receiptId);
    expect(result).toMatchObject({ receiver_name: masked.receiverName, receiver_address: masked.receiverAddress });
    for (const value of Object.values(masked)) expect(viewerText(result)).not.toContain(value);
    // The helper before this one passes neither on, and a value masked whole says nothing.
    for (const reply of [outbound, { ...outbound, receiverName: null, receiverAddress: null }, { ...outbound, receiverName: '*** ***', receiverAddress: ' ' }]) {
      const none = parsePosIndonesia(reply, outbound.receiptId);
      expect(none).not.toHaveProperty('receiver_name'); expect(none).not.toHaveProperty('receiver_address');
    }
  });

  it('reads an older waybill’s sentences by the step each names, and who took it', () => {
    const result = parsePosIndonesia(older, older.receiptId);
    expect(result).toMatchObject({ status: 'delivered', current_stage: 'delivered', current_stage_source: 'carrier_map',
      service_name: 'Kiriman Pos Indonesia', signed_by: 'Rizki', last_update_local: '2024-07-12T15:31:17' });
    expect(rows(result)).toEqual([
      ['2024-07-12T15:31:17', null, 'delivered', null],
      ['2024-07-12T09:43:21', null, 'out_for_delivery', 'KC GARUT, 44100'],
      ['2024-07-12T07:45:24', null, 'in_transit', 'KC GARUT, 44100'],
      ['2024-07-12T07:05:04', null, 'in_transit', 'KC GARUT, 44100'],
      ['2024-07-12T01:40:06', null, 'in_transit', 'SPP BANDUNG, 40400'],
      ['2024-07-12T00:12:25', null, 'in_transit', 'SPP BANDUNG, 40400'],
      ['2024-07-11T23:40:10', null, 'in_transit', 'SPP BANDUNG, 40400'],
      ['2024-07-11T23:37:28', null, 'in_transit', 'SPP BANDUNG, 40400'],
      ['2024-07-11T19:32:50', null, 'in_transit', 'AGEN SANGKALI, 40199'],
      ['2024-07-11T19:30:46', null, 'in_transit', 'AGEN SANGKALI, 40199'],
      ['2024-07-11T19:25:35', null, 'in_transit', 'AGEN SANGKALI, 40199'],
      ['2024-07-11T19:15:58', null, 'accepted', 'AGEN SANGKALI, 40199']]);
  });

  it('names the postman of the newest round, and no clerk, role or staff number', () => {
    const reply = (...descriptions: string[]) => parsePosIndonesia(shipment(descriptions.map((description, index) =>
      ({ date: `2026-07-0${index + 1} 08:00:00`, description }))), NUMBER);
    const assigned = 'On Delivery | Budi Contoh sudah ditugaskan dan paket siap diantar';
    const sheet = 'Barang anda telah diproses DeliveryRunsheet oleh Citra Loket (990000001) di KC CONTOH 99999 dan diterima oleh Dewi Contoh (990000002)';
    const result = reply(assigned, 'Delivered | Paket telah diterima oleh ( Eka Penerima ) - ( DITERIMA KELUARGA )');
    expect(result).toMatchObject({ current_stage: 'delivered', courier_name: 'Budi Contoh', signed_by: 'Eka Penerima' });
    expect(viewerText(result)).not.toMatch(/Budi|Eka/);
    expect(reply(sheet).courier_name).toBe('Dewi Contoh');
    expect(reply(sheet, 'Barang anda gagal antar oleh Fajar Contoh dengan alasan alamat tidak jelas').courier_name).toBe('Fajar Contoh');
    expect(reply('Barang anda selesai dikirim oleh Gita Contoh (990000003) dan diterima oleh Eka Penerima (DITERIMA KELUARGA)'))
      .toMatchObject({ courier_name: 'Gita Contoh', signed_by: 'Eka Penerima' });
    for (const nobody of ['Barang anda selesai dikirim oleh (PETUGAS POS) dan diterima oleh Eka Penerima (DITERIMA KELUARGA)',
      'Connote telah dibuat oleh Citra Loket di lokasi KOTACONTOH 80999']) expect(reply(nobody)).not.toHaveProperty('courier_name');
  });

  it('reads scan wording for the wording rules without staff, recipients and office codes', () => {
    for (const [wording, kept] of [
      ['Barang anda selesai dikirim oleh (PETUGAS POS) dan diterima oleh Ani Contoh (DITERIMA KELUARGA) (Diterima Sialamat)',
        'Barang anda selesai dikirim dan diterima'],
      ['Barang anda diterima oleh satpam', 'Barang anda diterima'],
      ['Connote telah dibuat oleh Ani Contoh di lokasi KOTACONTOH 80999', 'Connote telah dibuat di lokasi KOTACONTOH'],
      ['Barang anda gagal antar oleh Budi Contoh dengan alasan alamat tidak jelas', 'Barang anda gagal antar dengan alasan alamat tidak jelas'],
      ['Diproses di DC CONTOH 4099J pada 2026-07-01', 'Diproses di DC CONTOH pada 2026-07-01'],
    ] as const) expect(posIndonesiaWording(wording), wording).toBe(kept);
  });

  it('drops repeated scans, orders scans of one second by the reply, stages new statuses by their words and caps long histories', () => {
    const scan = { date: '2026-07-01 08:00:00', description: 'On Shipping | Paket tiba di Hub CONTOH 99999' };
    const later = { date: '2026-07-01 08:00:00', description: 'On Delivery | Kurir Contoh sudah ditugaskan dan paket siap diantar' };
    expect(rows(parsePosIndonesia(shipment([scan, scan, later]), NUMBER))).toEqual([
      ['2026-07-01T08:00:00', 'On Delivery', 'out_for_delivery', null],
      ['2026-07-01T08:00:00', 'On Shipping', 'in_transit', 'Hub CONTOH, 99999']]);
    // The round's end without a delivery, whose label is no status of the page's.
    const again = { date: '2026-07-01 08:00:00', description: 'On Delivery: 1st Attempt | Paket akan diantar ulang karena (DI LUAR AREA ANTARAN)' };
    expect(rows(parsePosIndonesia(shipment([again]), NUMBER))).toEqual([['2026-07-01T08:00:00', null, 'failed_attempt', null]]);
    const unknown = parsePosIndonesia(shipment([{ date: '2026-07-01 08:00:00', description: 'Returned | Paket dikembalikan ke pengirim' }]), NUMBER);
    expect(unknown.events?.[0]).toMatchObject({ provider_code: 'Returned', stage: 'returned', stage_source: expect.stringMatching(/^wording:/) });
    const unread = parsePosIndonesia(shipment([{ date: '2026-07-01 08:00:00', description: 'Lorem ipsum' }]), NUMBER);
    expect(unread).toMatchObject({ status: 'unknown', last_status_text: 'Lorem ipsum' });
    expect(unread).not.toHaveProperty('current_stage');
    const many = Array.from({ length: 150 }, (_, i) => ({ date: `2026-07-01 ${String(Math.floor(i / 60)).padStart(2, '0')}:${String(i % 60).padStart(2, '0')}:00`,
      description: `On Shipping | Paket diproses di Hub CONTOH ${i}` }));
    expect(parsePosIndonesia(shipment(many), NUMBER).events).toHaveLength(100);
  });

  it('reads nothing as a missing item and a refused token as a challenge, and binds the reply to the whole number', () => {
    expect(() => parsePosIndonesia({ result: 'none' }, NUMBER)).toThrow(expect.objectContaining({ kind: 'not_found' }));
    expect(() => parsePosIndonesia({ result: 'code', code: 'CAPTCHA_INVALID' }, NUMBER)).toThrow(expect.objectContaining({ kind: 'challenge' }));
    expect(() => parsePosIndonesia({ result: 'code', code: 'RATE_LIMITED' }, NUMBER)).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    expect(() => parsePosIndonesia(shipment([]), NUMBER)).toThrow(expect.objectContaining({ name: 'NoHistoryError' }));
    expect(() => parsePosIndonesia(shipment(null), NUMBER)).toThrow(expect.objectContaining({ name: 'NoHistoryError' }));
    expect(() => parsePosIndonesia(delivered, outbound.receiptId)).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    expect(() => parsePosIndonesia({ ...delivered, receiptId: '' }, NUMBER)).toThrow(expect.objectContaining({ kind: 'schema' }));
    for (const reply of [null, 'shipment', { result: 'unreadable' }, shipment('rows'), shipment([{ date: '01-07-2026 08:00', description: 'On Shipping | x' }]),
      shipment([{ date: '2026-07-01 24:00:00', description: 'On Shipping | x' }]), shipment([{ date: '2026-07-01 08:00:00', description: '' }]),
      shipment([{ date: '2026-07-01 08:00:00', description: 7 }]), shipment([null])]) {
      expect(() => parsePosIndonesia(reply, NUMBER), JSON.stringify(reply)).toThrow(expect.objectContaining({ kind: 'schema' }));
    }
  });

  it('asks the browser service for the tracking page and its bound reply', async () => {
    const h = harness();
    await expect(h.tracker.fetch(NUMBER)).resolves.toMatchObject({ current_stage: 'delivered' });
    expect(h.fetcher).toHaveBeenCalledTimes(1);
    expect(JSON.parse(String(h.fetcher.mock.calls[0]?.[1]?.body))).toMatchObject({ url: `https://www.posindonesia.co.id/en/tracking/${NUMBER}`,
      skipHttp: true, maxTier: 3, captureResponses: [PAGE] });
    expect(adapter(h.environment)).toMatchObject({ id: 'pos-indonesia', steps: ['trawl'] });
    expect(adapter(h.environment).recognize).toBeUndefined();
    await expect(adapter(h.environment).recognizeWithBrowser!(NUMBER)).resolves.toMatchObject({ known: true, lastActivityLocal: '2026-10-09T10:13:50' });
    await expect(harness([capture({ result: 'none' })]).tracker.fetch(' lp 107 221 675 jp ')).rejects.toMatchObject({ kind: 'not_found' });
    const stopped = new AbortController(); stopped.abort();
    await expect(h.tracker.fetch(NUMBER, { signal: stopped.signal })).rejects.toThrow();
    await expect(h.tracker.fetch(NUMBER, { budgetMs: 1000 })).rejects.toMatchObject({ kind: 'budget' });
  });

  it('reads the reply’s and the page’s refusals as what they are', async () => {
    await expect(harness([capture({ result: 'code', code: 'CAPTCHA_INVALID' })]).tracker.fetch(NUMBER)).rejects.toMatchObject({ kind: 'challenge' });
    await expect(harness([capture(null, { status: 403, body: '' })]).tracker.fetch(NUMBER)).rejects.toMatchObject({ kind: 'challenge' });
    await expect(harness([capture(null, { body: null, error: 'challenge-html' })]).tracker.fetch(NUMBER)).rejects.toMatchObject({ kind: 'challenge' });
    await expect(harness([capture(null, { status: 400, body: '' })]).tracker.fetch(NUMBER)).rejects.toMatchObject({ kind: 'transport', status: 400 });
    await expect(harness([capture(null, { status: 500, body: '' })]).tracker.fetch(NUMBER)).rejects.toMatchObject({ kind: 'indeterminate', status: 500 });
    await expect(harness([capture(null, { status: 429, body: '', headers: { 'retry-after': '60' } })]).tracker.fetch(NUMBER)).rejects.toMatchObject({ kind: 'rate_limited', retryAfterMs: 60000 });
    await expect(harness([capture(delivered, { trackingNumberSubmitted: outbound.receiptId })]).tracker.fetch(NUMBER)).rejects.toMatchObject({ kind: 'schema' });
    await expect(harness([capture(), capture(), capture()]).tracker.fetch(NUMBER)).rejects.toMatchObject({ kind: 'schema' });
    await expect(harness([capture()], 'pos-indonesia-reply', 200, posIndonesiaPageUrl(outbound.receiptId)).tracker.fetch(NUMBER)).rejects.toMatchObject({ kind: 'schema' });
    await expect(harness([capture(delivered, { truncated: true })]).tracker.fetch(NUMBER)).rejects.toMatchObject({ kind: 'transport' });
    await expect(harness([capture(null, { body: null, error: 'invalid-reply' })]).tracker.fetch(NUMBER)).rejects.toMatchObject({ kind: 'schema' });
    await expect(harness([capture(null, { body: null, error: 'body-read' })]).tracker.fetch(NUMBER)).rejects.toMatchObject({ kind: 'transport' });
    await expect(harness([], 'pos-indonesia-capture_missing', 403).tracker.fetch(NUMBER)).rejects.toMatchObject({ kind: 'challenge' });
    await expect(harness([], 'pos-indonesia-verification_unfinished').tracker.fetch(NUMBER)).rejects.toMatchObject({ kind: 'challenge' });
    await expect(harness([], 'pos-indonesia-capture_missing').tracker.fetch(NUMBER)).rejects.toMatchObject({ kind: 'transport' });
    await expect(harness([], 'pos-indonesia-runtime').tracker.fetch(NUMBER)).rejects.toMatchObject({ kind: 'transport' });
  });

  it('needs the browser service', async () => {
    await expect(new PosIndonesiaTracker({ env: {}, browserExecutablePath: null, recorder: NOOP_RECORDER, trawl: null }).fetch(NUMBER))
      .rejects.toMatchObject({ kind: 'challenge' });
  });

  it('takes waybills, eleven-digit barcodes and S10 codes, and nothing else, without a request', async () => {
    const h = harness();
    for (const number of ['P2613019990001', 'P2607329990001', 'P260701999000', 'Q2607019990001', 'RR900000018ID', '1590000000',
      '159000000012', 'ABC', 'P2607019990001'.repeat(5)]) {
      await expect(h.tracker.fetch(number), number).rejects.toMatchObject({ kind: 'invalid_input' });
      await expect(adapter(h.environment).recognizeWithBrowser!(number), number).resolves.toEqual({ known: false, lastActivityAt: null });
    }
    expect(h.fetcher).not.toHaveBeenCalled();
    for (const number of ['15900000001', 'rr 900 000 019 id', 'P2607019990001']) expect(normalizePosIndonesiaNumber(number)).toMatch(/^[A-Z0-9]+$/);
  });

  it('is asked in the browser phase about waybills and its own S10 items, and reads its links', () => {
    const waybill = older.receiptId;
    expect(detectCarrierMatch(waybill)).toMatchObject({ carrier: 'unknown', confidence: 'low', candidates: ['pos-indonesia'] });
    // The tracking page needs a browser for its Turnstile check, so plain HTTP recognition never asks it.
    expect(recognitionAskedCarriers(waybill)).not.toContain('pos-indonesia');
    expect(recognitionAskedCarriers(waybill, { phase: 'browser' })).toContain('pos-indonesia');
    expect(recognitionAskedCarriers('RR900000019ID')).not.toContain('pos-indonesia');
    expect(recognitionAskedCarriers('RR900000019ID', { phase: 'browser' })[0]).toBe('pos-indonesia');
    // No rule claims eleven-digit barcodes for it.
    expect(recognitionAskedCarriers('15900000001', { phase: 'browser' })).not.toContain('pos-indonesia');
    for (const link of [`https://www.posindonesia.co.id/id/tracking/${waybill}`, `https://www.posindonesia.co.id/en/tracking/${waybill}`,
      `https://www.posindonesia.co.id/id/tracking?resi=${waybill}`]) {
      expect(parseTrackingInput(link), link).toMatchObject({ trackingNumber: waybill, carrier: 'pos-indonesia', source: 'link' });
    }
  });
});

describe('Pos Indonesia status vocabulary', () => {
  it.each(statuses.entries)('maps $wording', entry => {
    const code = 'code' in entry && entry.code ? entry.code : null;
    const own = code !== null || entry.confirmedBy === 'live';
    // The page's English statuses and the steps of its older sentences are its own; other trackers' wordings go to the shared rules.
    expect(statusMap.stage(code, normalizeStatusWording(entry.wording))).toBe(own ? entry.stage : undefined);
    if (own) expect(posIndonesiaStage(code, entry.wording)).toEqual({ stage: entry.stage, source: 'carrier_map' });
  });

  it('reads a status by its whole name only', () => {
    for (const code of ['constructor', 'toString', '__proto__', 'delivered', 'On']) expect(statusMap.stage(code, ''), code).toBeUndefined();
    expect(statusMapAnswer({ carrier: 'pos-indonesia', providerCode: 'On Delivery', description: 'On Delivery | Kurir Contoh sudah ditugaskan' }))
      .toEqual({ kind: 'mapped', stage: 'out_for_delivery' });
  });
});
