import { describe, expect, it, vi } from 'vitest';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { viewerText } from '../../testing/viewerText.js';
import { adapter } from './adapter.js';
import { parseSuratHistory, SURAT_HISTORY, SURAT_ORIGIN, suratHistoryTokens, suratKargoResult, suratParcel } from './parser.js';

const NUMBER = '82460739162048';
const PAGE = `${SURAT_ORIGIN}/KargoTakip/?kargotakipno=${NUMBER}`;
const TOKEN = 'a'.repeat(32);
const fixture = () => `<input name="kargotakipno"><table><thead><tr><th>Kayıt Tarihi</th><th>Planlanan Teslim Tarihi</th><th>Web Sipariş Kodu</th><th>Kargo Takip No</th></tr></thead>
<tbody><tr><td>PRIVATE date</td><td>PRIVATE estimate</td><td>PRIVATE order</td><td>824***********</td></tr></tbody></table>
<div data-hareket-url="${SURAT_HISTORY}"><button class="js-hareket-getir" data-token="${TOKEN}"></button><button class="js-hareket-getir" data-token="${TOKEN}"></button></div><p>PRIVATE recipient</p>`;
const history = () => [{ HareketTipi: 'Teslim Edildi', HareketTarihi: '12.03.2026 13:40:48', HareketYeri: 'Sample Acente', recipient: 'PRIVATE recipient' },
  { HareketTipi: 'Kurye Dağıtıma Çıktı', HareketTarihi: '12.03.2026 09:00:00', HareketYeri: 'Sample Acente' }];
const carrier = (fetcher: typeof fetch) => adapter({ fetcher, recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null, userAgent: 'SyntheticHost/1.0' });

describe('Sürat Kargo merchant tracking flow', () => {
  it('gets the whole-number page then opens its deduplicated guest capability in the same session', async () => {
    const page = new Response(fixture(), { headers: { 'Set-Cookie': 'session=synthetic; Path=/; Secure' } });
    Object.defineProperty(page, 'url', { value: PAGE });
    const fetcher = vi.fn<typeof fetch>().mockResolvedValueOnce(page)
      .mockResolvedValueOnce(new Response(JSON.stringify(history())));
    const result = await carrier(fetcher).track({ number: NUMBER }, { budgetMs: 2000.5 });
    expect(fetcher).toHaveBeenCalledTimes(2);
    expect(fetcher.mock.calls[0]![0]).toBe(PAGE);
    expect(fetcher.mock.calls[1]![0]).toBe(SURAT_ORIGIN + SURAT_HISTORY);
    expect(fetcher.mock.calls[1]![1]).toMatchObject({ method: 'POST', body: JSON.stringify({ kargotakipno: TOKEN }), signal: expect.any(AbortSignal) });
    const headers = new Headers(fetcher.mock.calls[1]![1]!.headers);
    expect(headers.get('cookie')).toContain('session=synthetic');
    expect(headers.get('User-Agent')).toBe('SyntheticHost/1.0');
    expect(result).toMatchObject({ status: 'delivered', delivered_at: '2026-03-12T13:40:48+03:00', last_update_local: '2026-03-12T13:40:48' });
    expect(JSON.stringify(result)).not.toMatch(/PRIVATE|aaaaaaaaaaaaaaaa/);
  });

  it('reads the recipient, who took the parcel, its weight and the planned day from the page', () => {
    const page = (planned: string, taker = 'Sample Taker', pieces = 1) => `<table><thead><tr><th colspan="2">GÖNDEREN</th><th colspan="2">ALICI</th></tr></thead><tbody>
      <tr><td><label for="EvrakBilgisi_AliciUnvan">Ünvan/Adı Soyadı</label></td><td>S*** S*****</td><td><label for="EvrakBilgisi_AliciUnvan">Ünvan/Adı Soyadı</label></td><td>S***** R********</td></tr>
      <tr><td><label for="EvrakBilgisi_GonderenAdres">Adres</label></td><td>P****** S*****</td><td><label for="EvrakBilgisi_AliciAdres">Adres</label></td><td>S***** M** S***** S** / S*****</td></tr>
      <tr><td><label for="EvrakBilgisi_GonderenTelefon">Telefon</label></td><td>01********</td><td><label for="EvrakBilgisi_AliciTelefon">Telefon</label></td><td>02********</td></tr></tbody></table>
      <table><thead><tr><th><label>Kayıt Tarihi</label></th><th><label>Planlanan Teslim Tarihi</label></th><th><label>Web Sipariş Kodu</label></th><th><label>Kargo Takip No</label></th></tr></thead>
      <tbody><tr><td>11.03.2026 10:00:00</td><td>${planned} </td><td></td><td>824***********</td></tr></tbody></table>
      <table><thead><tr><th><label>Adet</label></th><th><label>Birim</label></th><th><label>Desi</label></th><th><label>Kg</label></th><th><label>Teslim Alan</label></th></tr></thead>
      <tbody>${'<tr><td>1/1</td><td>Koli</td><td>12</td><td>3,5</td><td>TAKER</td></tr>'.replace('TAKER', taker).repeat(pieces)}</tbody></table>`;
    const delivered = suratKargoResult([parseSuratHistory(history())]);
    const done = suratParcel(page('13.03.2026'), delivered);
    expect(done).toMatchObject({ receiver_name: 'S***** R********', receiver_address: 'S***** M** S***** S** / S*****', signed_by: 'Sample Taker', weight_kg: 3.5, expected_delivery: null });
    expect(JSON.stringify(done)).not.toMatch(/0[12]\*|P\*/);
    expect(viewerText(done)).not.toMatch(/Taker|R\*|M\*/);
    const round = suratKargoResult([parseSuratHistory(history().slice(1))]);
    expect(suratParcel(page('13.03.2026'), round)).toMatchObject({ expected_delivery: '2026-03-13' });
    expect(suratParcel(page('13.03.2026'), round)).not.toHaveProperty('signed_by');
    expect(suratParcel(page('11.03.2026'), round)).toMatchObject({ expected_delivery: null });
    expect(suratParcel(page('13.03.2026', '', 2), delivered)).not.toHaveProperty('weight_kg');
    expect(suratParcel(page('13.03.2026', ''), delivered)).not.toHaveProperty('signed_by');
    expect(suratParcel(fixture(), delivered)).toEqual(delivered);
  });

  it('binds capabilities to the whole request and matching masked identifier', () => {
    expect(suratHistoryTokens(fixture(), NUMBER, PAGE)).toEqual([TOKEN]);
    for (const [html, url] of [[fixture().replace('824***********', '923***********'), PAGE], [fixture(), PAGE + '9'],
      [fixture(), PAGE.replace('www.suratkargo.com.tr', 'evil.example')]]) {
      expect(() => suratHistoryTokens(html!, NUMBER, url!)).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    }
    expect(() => suratHistoryTokens(fixture().replace(SURAT_HISTORY, 'https://evil.example/history'), NUMBER, PAGE)).toThrow(expect.objectContaining({ kind: 'schema' }));
    expect(() => suratHistoryTokens(fixture().replaceAll(TOKEN, 'not-a-token'), NUMBER, PAGE)).toThrow(expect.objectContaining({ kind: 'schema' }));
  });

  it('keeps an empty search form inconclusive and verification distinct from absence', () => {
    expect(() => suratHistoryTokens('<input name="kargotakipno">', NUMBER, PAGE)).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    for (const html of ['<title>Attention Required</title>', '<input name="UserCaptchaInput">']) {
      expect(() => suratHistoryTokens(html, NUMBER, PAGE)).toThrow(expect.objectContaining({ kind: 'challenge' }));
    }
    for (const data of [null, {}, [{ ...history()[0], HareketTarihi: '30.02.2026 12:00:00' }], [{ ...history()[0], HareketTipi: {} }]]) {
      expect(() => parseSuratHistory(data)).toThrow(expect.objectContaining({ kind: 'schema' }));
    }
  });

  it('parses scan dates the carrier sends without zero padding', () => {
    const events = parseSuratHistory([
      { HareketTipi: 'Kargo Araca Yüklendi', HareketTarihi: '2.11.2026 17:51:15', HareketYeri: 'Sample Acente' },
      { HareketTipi: 'Evrak Oluşturuldu', HareketTarihi: '2.11.2026 16:54:32', HareketYeri: 'Sample Acente' },
    ]);
    expect(events.map(event => event.time)).toEqual(['2026-11-02T17:51:15+03:00', '2026-11-02T16:54:32+03:00']);
    expect(events.map(event => event.local_time)).toEqual(['2026-11-02T17:51:15', '2026-11-02T16:54:32']);
    expect(parseSuratHistory([{ ...history()[0], HareketTarihi: '12.3.2026 13:40:48' }]).at(-1)!.time).toBe('2026-03-12T13:40:48+03:00');
  });

  it('reads the scans after a return as the way back, and a round at the same office as the end of it', () => {
    const row = (HareketTipi: string, day: number, HareketYeri: string) => ({ HareketTipi, HareketTarihi: `${day}.12.2026 10:00:00`, HareketYeri });
    const out = [row('İade Sürecinde', 9, 'Sample Acente'), row('Kurye Dağıtıma Çıktı', 8, 'Sample Acente'), row('Kargo Araca Yüklendi', 7, 'Sender Acente')];
    const back = [row('Kargo Araçtan İndirildi', 11, 'Sender Acente'), row('Kargo Araca Yüklendi', 10, 'Sample Acente'), ...out];
    expect(parseSuratHistory(back).map(event => event.stage)).toEqual(['exception', 'exception', 'exception', 'out_for_delivery', 'in_transit']);
    expect(suratKargoResult([parseSuratHistory(back)])).toMatchObject({ status: 'exception', current_stage: 'exception', last_status_text: 'Kargo Araçtan İndirildi' });
    const home = suratKargoResult([parseSuratHistory([row('Teslim Edildi', 12, 'Sender Acente'), ...back])]);
    expect(home).toMatchObject({ current_stage: 'returned' });
    expect(home.delivered_at).toBeUndefined();
    expect(suratKargoResult([parseSuratHistory([row('Teslim Edildi', 10, 'Sample Acente'), ...out])])).toMatchObject({ current_stage: 'delivered', delivered_at: '2026-12-10T10:00:00+03:00' });
    const redirected = [row('Teslim Edildi', 13, 'Third Acente'), row('Kurye Dağıtıma Çıktı', 12, 'Third Acente'), row('Yönlendirme Sürecinde', 10, 'Sample Acente'), ...out];
    expect(suratKargoResult([parseSuratHistory(redirected)])).toMatchObject({ current_stage: 'delivered', delivered_at: '2026-12-13T10:00:00+03:00' });
    const sent = [row('Teslim Edildi', 12, 'Sender Acente'), row('Yönlendirme Sürecinde', 12, 'Sender Acente'), ...back];
    expect(suratKargoResult([parseSuratHistory(sent)])).toMatchObject({ current_stage: 'returned' });
    expect(suratKargoResult([parseSuratHistory([row('Yönlendirme Sürecinde', 11, 'Sample Acente'), row('Kurye Dağıtıma Çıktı', 8, 'Sample Acente')])])).toMatchObject({ current_stage: 'in_transit' });
  });

  it('does not declare a multi-piece shipment delivered while one piece remains active', () => {
    const delivered = parseSuratHistory(history());
    const active = parseSuratHistory(history().slice(1));
    expect(suratKargoResult([delivered, active])).toMatchObject({ status: 'out_for_delivery', current_stage: 'out_for_delivery' });
    expect(suratKargoResult([delivered, active]).delivered_at).toBeUndefined();
    expect(suratKargoResult([delivered, delivered]).events).toHaveLength(2);
  });

  it('does not declare a shipment back with its sender while one piece is moving or says nothing', () => {
    const row = (HareketTipi: string, day: number, HareketYeri: string) => ({ HareketTipi, HareketTarihi: `${day}.12.2026 10:00:00`, HareketYeri });
    const home = parseSuratHistory([row('Teslim Edildi', 12, 'Sender Acente'), row('Kargo Araca Yüklendi', 10, 'Sample Aktarma'), row('İade Sürecinde', 9, 'Sample Acente')]);
    const round = parseSuratHistory([row('Kurye Dağıtıma Çıktı', 11, 'Sample Acente')]);
    expect(suratKargoResult([home, round])).toMatchObject({ current_stage: 'out_for_delivery', last_status_text: 'Kurye Dağıtıma Çıktı' });
    expect(suratKargoResult([home, home.slice(1)])).toMatchObject({ current_stage: 'exception', last_status_text: 'Kargo Araca Yüklendi' });
    expect(suratKargoResult([home, []])).toMatchObject({ current_stage: 'exception', last_status_text: 'Return of individual pieces', history_truncated: true });
    const mixed = suratKargoResult([home, parseSuratHistory(history())]);
    expect(mixed).toMatchObject({ current_stage: 'returned' });
    expect(mixed.delivered_at).toBeUndefined();
  });

  it.each([[403, 'challenge'], [404, 'transport'], [429, 'rate_limited'], [500, 'indeterminate']] as const)('preserves HTTP %i as %s', async (status, kind) => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(new Response('', { status }));
    await expect(carrier(fetcher).track({ number: NUMBER })).rejects.toMatchObject({ kind });
    expect(fetcher).toHaveBeenCalledTimes(1);
  });

  it('retains a history endpoint block and cancels before opening another piece', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValueOnce(new Response(fixture())).mockResolvedValueOnce(new Response('<title>Request Rejected</title>'));
    await expect(carrier(fetcher).track({ number: NUMBER })).rejects.toMatchObject({ kind: 'challenge' });
    const control = new AbortController();
    const stopped = vi.fn<typeof fetch>().mockImplementation(async () => { control.abort(); return new Response(fixture()); });
    await expect(carrier(stopped).track({ number: NUMBER }, { signal: control.signal })).rejects.toThrow();
    expect(stopped).toHaveBeenCalledTimes(1);
  });

  it('retains a history rate limit without exposing its capability in transport details', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValueOnce(new Response(fixture()))
      .mockResolvedValueOnce(new Response(TOKEN, { status: 429, headers: { 'Retry-After': '7' } }));
    try { await carrier(fetcher).track({ number: NUMBER }); expect.fail('expected rate limit'); }
    catch (error) {
      expect(error).toMatchObject({ kind: 'rate_limited', retryAfterMs: 7000 });
      expect(JSON.stringify(error)).not.toContain(TOKEN);
    }
  });

  it('omits guest capabilities and recipient details from malformed-history errors', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValueOnce(new Response(fixture()))
      .mockResolvedValueOnce(new Response(`<html>${TOKEN} PRIVATE recipient</html>`));
    try { await carrier(fetcher).track({ number: NUMBER }); expect.fail('expected malformed history'); }
    catch (error) {
      expect(error).toMatchObject({ kind: 'schema' });
      expect(JSON.stringify(error)).not.toMatch(/aaaaaaaaaaaaaaaa|PRIVATE/);
    }
  });
});

it('retains scanned pieces when another piece has no history', () => {
  const empty = parseSuratHistory([]);
  expect(() => suratKargoResult([empty, empty])).toThrow();
  for (const piece of [history(), history().slice(1)]) {
    const result = suratKargoResult([parseSuratHistory(piece), empty]);
    expect(result.history_truncated).toBe(true);
    expect(result.current_stage).not.toBe('delivered');
    expect(result.delivered_at).toBeUndefined();
    expect(result.events).toHaveLength(piece.length);
  }
});
