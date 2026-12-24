import { readFileSync } from 'node:fs';
import { load } from 'cheerio';
import { describe, expect, it } from 'vitest';
import { viewerText } from '../../testing/viewerText.js';
import { normalizeKargoturkNumber, parseKargoturk } from './parser.js';
import { kargoturkStage, statusMap } from './status.js';

const NUMBER = '974681350246', RETURN = '1974681350246';
const fixture = (name = 'tracking') => readFileSync(new URL(`./fixtures/${name}.html`, import.meta.url), 'utf8');

describe('KargoTurk history', () => {
  it('binds both whole barcodes and projects branch/activity clocks without the shipper or proof links', () => {
    const result = parseKargoturk(fixture(), NUMBER);
    expect(result).toMatchObject({ status: 'delivered', current_stage: 'delivered', last_update: null, last_update_local: '2026-07-04T13:30:00' });
    expect(result.events).toHaveLength(6);
    expect(result.events![0]).toMatchObject({ stage: 'delivered', location: 'EXAMPLE ŞUBE' });
    expect(result.events![1]).not.toHaveProperty('stage'); expect(result.events![2]).not.toHaveProperty('stage');
    expect(result.events!.every(event => event.local_time && !event.time)).toBe(true);
    expect(JSON.stringify(result)).not.toMatch(/PRIVATE (?:SHIPPER|PROOF)|private-proof/);
  });

  it('names the courier of the round, the town after a masked street and the weight', () => {
    const page = (address: string, couriers: Record<number, string>) => {
      const $ = load(fixture());
      $('.trk-info-value').last().text(address);
      $('main').append('<div class="trk-info-row"><span class="trk-info-label">Ağırlık</span><span class="trk-info-value">1.40 kg</span></div>');
      for (const [row, name] of Object.entries(couriers)) $('table tbody tr').eq(Number(row)).children('td').eq(1).text(name);
      return parseKargoturk($.html(), NUMBER);
    };
    const result = page('ÖRN* * * 12 * ÖRNEKKÖY/ÖRNEKİL', { 0: 'TOPLAYAN KİŞİ', 1: '-', 2: 'AYŞE ÖRNEK', 3: 'ÖRNEK-OPERASYON', 4: 'DENİZ CAN ÖRNEK', 5: 'ÖRNEK ŞUBE' });
    expect(result).toMatchObject({ courier_name: 'DENİZ CAN ÖRNEK', receiver_address: 'ÖRNEKKÖY/ÖRNEKİL', weight_kg: 1.4 });
    expect(viewerText(result)).not.toMatch(/DENİZ|AYŞE|TOPLAYAN|ÖRNEKKÖY/);
    // The office's accounts, a single word and whoever took the parcel in are nobody on the round.
    const offices = page('ÖRN* * * 12', { 0: 'TOPLAYAN KİŞİ', 1: 'TOPLAYAN KİŞİ', 2: 'ÖRNEK ŞUBE 2', 3: 'TOPLAYAN KİŞİ', 4: 'ÖRNEK', 5: 'ÖRNEK-OPERASYON' });
    for (const field of ['courier_name', 'receiver_address']) expect(offices).not.toHaveProperty(field);
  });

  it('distinguishes depot return from completed return to the sending company', () => {
    const result = parseKargoturk(fixture('returned'), RETURN);
    expect(result.current_stage).toBe('returned'); expect(result.events).toHaveLength(4);
    expect(result.events![1]).toMatchObject({ stage: 'in_transit', description: 'Çıkış Şubesine Geri Geldi' });
    expect(result.events![2]).toMatchObject({ stage: 'exception' });
    expect(kargoturkStage('Şubeden İade Olarak Yönlendirildi')).toBe('exception');
    expect(statusMap.gaps).toHaveLength(4);
  });

  it('retains a delivery round through a communication notice but not through an unknown new phase', () => {
    const $ = load(fixture()); $('table tbody tr').slice(-2).remove(); $('.trk-status-text h2').text('Dağıtımda');
    expect(parseKargoturk($.html(), NUMBER).current_stage).toBe('out_for_delivery');
    $('table tbody tr').last().children('td').eq(2).text('New logistics phase');
    expect(parseKargoturk($.html(), NUMBER).status).toBe('unknown');
  });

  it('keeps the specific absent tracker view separate from mixed results, changes and impossible dates', () => {
    expect(() => parseKargoturk(fixture('not-found'), NUMBER)).toThrow(expect.objectContaining({ kind: 'not_found' }));
    for (const html of [fixture().replace(`class="trk-status-barcode">${NUMBER}`, `class="trk-status-barcode">${NUMBER}0`),
      fixture().replace('Müşteri Barkod', 'Another label'), fixture().replace('04.07.2026', '30.02.2026'),
      fixture().replace('13:30', '24:00'), fixture().replace('Kanıt</th>', 'Signature</th>'),
      fixture('not-found').replace('Kargo takip kodu bulunamadı.', 'Unavailable'), fixture() + fixture('not-found')]) {
      expect(() => parseKargoturk(html, NUMBER)).toThrow(expect.objectContaining({ kind: 'schema' }));
    }
    expect(normalizeKargoturkNumber(' 974681 350246 ')).toBe(NUMBER);
    expect(() => normalizeKargoturkNumber('97468135024')).toThrow(expect.objectContaining({ reason: 'unsupported_reference' }));
  });
});
