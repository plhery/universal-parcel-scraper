import { readFileSync } from 'node:fs';
import { load } from 'cheerio';
import { describe, expect, it, vi } from 'vitest';
import { normalizeCarrierResult } from '../../core/result/index.js';
import { recognitionAskedCarriers } from '../../core/catalog/recognition.js';
import { detectCarrierMatch } from '../../core/detection/index.js';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { adapter, parse, YanwenTracker } from './adapter.js';
import { yanwenTrackingUrl } from './number.js';
import { sameInstantIdentityPolicy } from './app.js';
import { InvalidInputError } from '../../core/errors/index.js';
import { statusMapAnswer } from '../../core/catalog/statusMaps.js';
import { viewerText } from '../../testing/viewerText.js';
import statuses from './statuses.json' with { type: 'json' };
import { withReturnStates } from '../../core/status/returnState.js';
import { normalizeStatusWording } from '../../core/status/statusMap.js';
import { scanTemplate } from '../../core/status/templates.js';
import { statusMap, yanwenCategory, yanwenStatus } from './status.js';

const NUMBER = 'UK000000005YP';
const fixture = (name = 'delivered') => readFileSync(new URL(`./fixtures/${name}.html`, import.meta.url), 'utf8');
const NONE_ICON = '/static/img/timeline_none.png';

/** The fixture with its delivery scan reworded and, unless kept, without its LM40 icon. */
function reworded(wording: string, keepIcon = false) {
  const $ = load(fixture());
  $('.cz_r h6').filter((_, element) => $(element).text().endsWith('Delivered.')).text(wording);
  if (!keepIcon) $('.cz_c img[src$="LM40.png"]').attr('src', NONE_ICON);
  return $;
}

type Row = [day: string, clock: string, place: string, wording: string, icon?: string];

/** The fixture with both timelines replaced by these rows, newest first, and the category and destination given. */
function history(rows: Row[], category?: string, country?: string, lastMile?: string) {
  const $ = load(fixture());
  if (category) $('input[name=wcdhA]').attr('status', category);
  if (country) $('.cx_top_nr').each((_, element) => { $(element).children('.colFlex').eq(3).text(country); });
  if (lastMile) $('.cx_top_nr').each((_, element) => { $(element).children('.colFlex').eq(1).text(lastMile); });
  $('.czhaodl dl').html(rows.map(([day, clock, where, wording, icon]) => `<dt>${day}</dt><dd><p class="timePoint">${clock}</p>`
    + `<div class="cz_c"><img src="${icon ? `/static/img/${icon}.png` : NONE_ICON}"></div>`
    + `<div class="cz_r">${where ? `<h6>[${where}]</h6>` : ''}<h6>${wording}</h6></div></dd>`).join(''));
  return parse($.html(), NUMBER);
}

/** The fixture with a last-mile reference and the notes naming its distributor. */
function distributed(reference: string, name: string, site: string) {
  const $ = load(fixture());
  $('.cx_top_nr').each((_, element) => { $(element).children('.colFlex').eq(1).html(`${reference}<a></a>`); });
  $('.cx_lb').append(`<div class="addNotes"><span>Additional Notes</span><p>Distributor: ${name}</p><p>Distributor
    Website: ${site}</p><p>Contact Number: PRIVATE_CONTACT</p></div>`);
  return parse($.html(), NUMBER);
}

describe('Yanwen result projection', () => {
  it('binds both responsive result copies and reads per-scan GMT offsets', () => {
    const result = normalizeCarrierResult(parse(fixture(), NUMBER));
    expect(result).toMatchObject({ status: 'delivered', current_stage: 'delivered', last_update: '2026-03-05T12:00:00+01:00',
      delivered_at: '2026-03-05T12:00:00+01:00', destination_country: 'IT', delivery_tracking_number: '6000000000001' });
    expect(result.events).toHaveLength(4);
    expect(result.events?.map((event) => event.stage)).toEqual(['delivered', 'out_for_delivery', 'in_transit', 'accepted']);
    expect(result.events?.at(-1)?.time).toBe('2026-03-02T14:00:00+08:00');
    expect(result.events?.[0]!.location).toBe('Example facility');
    expect(JSON.stringify(result)).not.toContain('PRIVATE');
  });

  it('requires actual result identity and rejects disagreeing responsive copies', () => {
    expect(() => parse(`<input value="${NUMBER}">${fixture().replaceAll(NUMBER, 'UK000000014YP')}`, NUMBER)).toThrow('different or ambiguous');
    expect(() => parse(fixture().replaceAll(NUMBER, 'UK000000014GB'), NUMBER)).toThrow('different or ambiguous shipment (1 listed, 0 matching)');
    expect(() => parse('<html><body></body></html>', NUMBER)).toThrow('different or ambiguous shipment (0 listed, 0 matching)');
    const $ = load(fixture());
    $('.cx_lb').last().find('.cz_r h6').last().text('Different history');
    expect(() => parse($.html(), NUMBER)).toThrow('inconsistent');
    const duplicates = load(fixture());
    duplicates('.ny_cxjg').append(duplicates('input[name=wcdhA]').clone());
    expect(() => parse(duplicates.html(), NUMBER)).toThrow('ambiguous');
  });

  it('reads a parcel Yanwen has renumbered from the page that lists it alone, under its new number', () => {
    const NEW = 'UK000000014YP';
    const page = fixture().replaceAll(NUMBER, NEW);
    const result = normalizeCarrierResult(parse(page, NUMBER));
    expect(result).toMatchObject({ status: 'delivered', canonical_tracking_number: NEW, destination_country: 'IT', delivery_tracking_number: '6000000000001' });
    expect(result.events).toHaveLength(4);
    // Another series, another service's number and a page that names the asked number beside it stay another shipment's.
    for (const [listed, asked] of [['UL000000014YP', NUMBER], [NEW, 'YWABC000000000001']] as const) {
      expect(() => parse(fixture().replaceAll(NUMBER, listed), asked)).toThrow('different or ambiguous');
    }
    expect(() => parse(`${page}<p>${NUMBER}</p>`, NUMBER)).toThrow('different or ambiguous');
    // A page without scans for it never says the asked number is unknown.
    expect(() => parse(fixture('not-found').replaceAll(NUMBER, NEW), NUMBER)).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
  });

  it('recognizes only the explicit identity-bound missing-item result', () => {
    expect(() => parse(fixture('not-found'), NUMBER)).toThrow(expect.objectContaining({ kind: 'not_found' }));
    expect(() => parse(fixture('not-found').replaceAll('No information was found', 'Maintenance'), NUMBER)).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    expect(() => parse(fixture('not-found').replace('查询不到', '未知'), NUMBER)).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    expect(() => parse('<input id="numbers_en"><h1>YW TRACKING</h1>', NUMBER)).toThrow(expect.objectContaining({ kind: 'schema' }));
  });

  it('answers a last-mile number with the parcel whose page names it', () => {
    const LAST_MILE = 'YWABC000000000001';
    const page = (reference = LAST_MILE, named = LAST_MILE) => {
      const $ = load(fixture());
      $('.ny_cxjg').append(`<input name="wcdhB${NUMBER}" type="hidden" value="${named}">`);
      $('.cx_top_nr').each((_, element) => { $(element).children('.colFlex').eq(1).html(`${reference}<a></a>`); });
      return $.html();
    };
    const result = normalizeCarrierResult(parse(page(), LAST_MILE));
    expect(result).toMatchObject({ status: 'delivered', canonical_tracking_number: NUMBER, delivered_at: '2026-03-05T12:00:00+01:00' });
    expect(result.delivery_tracking_number).toBeUndefined();
    expect(result.events).toHaveLength(4);
    // Asked by its own number, the parcel still hands off to the last-mile number.
    const own = parse(page(), NUMBER);
    expect(own.delivery_tracking_number).toBe(LAST_MILE);
    expect(own.canonical_tracking_number).toBeUndefined();
    // The identity field and every summary copy must name the number.
    expect(() => parse(page('YWABC000000000002'), LAST_MILE)).toThrow('different or ambiguous');
    expect(() => parse(page(LAST_MILE, 'YWABC000000000002'), LAST_MILE)).toThrow('different or ambiguous');
    const $ = load(page());
    $('.cx_top_nr').last().children('.colFlex').eq(1).html('YWABC000000000002<a></a>');
    expect(() => parse($.html(), LAST_MILE)).toThrow('different or ambiguous shipment (another last-mile number)');
  });

  it.each(['date', 'offset', 'empty', 'missing-timeline'])('rejects invalid %s instead of promoting earlier scans', (mode) => {
    const $ = load(fixture());
    if (mode === 'date') $('.czhaodl dt').first().text('2026-02-30');
    if (mode === 'offset') $('.timePoint').first().text('12:00:00 [GMT+unknown]');
    if (mode === 'empty') $('.cz_r').first().find('h6').last().empty();
    if (mode === 'missing-timeline') $('.czhaodl').first().remove();
    expect(() => parse($.html(), NUMBER)).toThrow();
  });

  it('reports a delivery only from a delivered scan, never from the category or progress rail', () => {
    const result = parse(reworded('Expected delivery').html(), NUMBER);
    expect(result.status).toBe('unknown');
    expect(result.current_stage).toBeUndefined();
    expect(result.events?.[0]!.stage).toBeUndefined();
    expect(result.delivered_at).toBeUndefined();
  });

  it('reads the LM40 delivery scan whatever wording the last-mile carrier used', () => {
    const $ = reworded('Synthetic delivery wording', true);
    expect(parse($.html(), NUMBER)).toMatchObject({ status: 'delivered', current_stage: 'delivered', delivered_at: '2026-03-05T12:00:00+01:00' });
    // A later notice leaves the delivery and its time in place.
    $('.czhaodl dl').prepend(`<dt>2026-03-06</dt><dd><p class="timePoint">08:00:00 [GMT+01]</p><div class="cz_c"><img src="${NONE_ICON}"></div><div class="cz_r"><h6>Synthetic notice</h6></div></dd>`);
    expect(parse($.html(), NUMBER)).toMatchObject({ status: 'delivered', current_stage: 'delivered', last_status_text: 'Synthetic notice',
      delivered_at: '2026-03-05T12:00:00+01:00' });
  });

  it('tells where USPS or GOFO left a delivered parcel, from the scan that says it', () => {
    expect(parse(reworded('Delivered, Front Door/Porch', true).html(), NUMBER)).toMatchObject({ current_stage: 'delivered', delivery_note: 'Front Door/Porch' });
    expect(viewerText(parse(reworded('Delivered, Front Door/Porch', true).html(), NUMBER))).not.toContain('Porch');
    expect(parse(reworded('Delivered by Example DO', true).html(), NUMBER)).not.toHaveProperty('delivery_note');
  });

  it.each([
    ['正在派送', 'out_for_delivery', 'out_for_delivery'], ['到达待取', 'out_for_delivery', 'ready_for_pickup'], ['制单完成', 'pending', 'registered'],
    ['投递失败', 'exception', 'failed_attempt'], ['包裹异常', 'exception', 'exception'], ['包裹退回', 'exception', 'returned'],
    ['运输途中', 'in_transit', undefined], ['追踪结束', 'unknown', undefined],
  ])('takes the status from the %s category when the newest wording is new', (category, status, stage) => {
    const $ = reworded('Synthetic partner wording');
    $('input[name=wcdhA]').attr('status', category);
    const result = parse($.html(), NUMBER);
    expect(result.status).toBe(status);
    expect(result.current_stage).toBe(stage);
    expect(result.events?.[0]!.stage).toBeUndefined();
    expect(result.delivered_at).toBeUndefined();
  });

  it('names the distributor when the catalog knows it and its detection offers the reference, or its name and site agree', () => {
    expect(distributed('UUS0000000000000001', 'UniUni', 'https://www.uniuni.com/')).toMatchObject({ delivery_carrier: 'uniuni', delivery_tracking_number: 'UUS0000000000000001' });
    expect(distributed('UNI00Z0000000000001', 'UniUni', 'https://www.uniuni.com/'))
      .toMatchObject({ delivery_carrier: 'uniuni', delivery_tracking_number: 'UNI00Z0000000000001' });
    for (const [name, site] of [['UniUni', 'https://www.example.com/'], ['UniUni', 'https://www.usps.com/'], ['Example Post', '']] as const) {
      const unoffered = distributed('UNI00Z0000000000001', name, site);
      expect(unoffered.delivery_carrier, `${name} ${site}`).toBeUndefined();
      expect(unoffered.delivery_tracking_number).toBe('UNI00Z0000000000001');
    }
    expect(distributed('YWEXA010000000001', 'YANWEN', 'https://www.yanwenexpress.com/').delivery_carrier).toBeUndefined();
    expect(distributed('UUS0000000000000001', 'Example Post', 'https://www.example.com/').delivery_carrier).toBeUndefined();
    expect(JSON.stringify(distributed('UUS0000000000000001', 'UniUni', 'https://www.uniuni.com/'))).not.toContain('PRIVATE');
  });

  it('names the partner whose name and site agree on a number of another series', () => {
    // Synthetic, in the layouts of the last-mile numbers Yanwen gives beside these notes.
    expect(distributed('YW000000001', 'Intelcom', 'https://dragonflyshipping.ca/en/').delivery_carrier).toBe('intelcom');
    expect(distributed('YWUA00000000000001NGUS', 'nova', 'https://novaposhtaglobal.ua/track/').delivery_carrier).toBe('nova-global');
    // A name new to the catalog stands behind its site.
    expect(distributed('G00000000001', 'YTO', 'https://www.ytoglobal.com/').delivery_carrier).toBe('yto');
    // The letters of a postal number name the post that issued it, not the carrier that delivers it.
    expect(distributed('MH000000005FI', 'Matkahuolto', 'https://www.matkahuolto.fi/en').delivery_carrier).toBe('matkahuolto');
    expect(distributed('RP000000005SG', 'Quantium', 'http://track.quantiumsolutions.com/').delivery_carrier).toBe('quantium-solutions');
    // JiaYou's own number under UniUni's name stays JiaYou's; a bare brand on one network's site names none.
    expect(distributed('GV00CAA0U000000001', 'UniUni', 'https://www.uniuni.com/tracking/').delivery_carrier).toBeUndefined();
    expect(distributed('0000000001', 'DPD', 'https://www.speedy.bg/en/track-shipment').delivery_carrier).toBeUndefined();
    expect(distributed('YWE00000000000001', 'Other', '').delivery_carrier).toBeUndefined();
  });

  it('names Emile as the distributor of its EM…CA reference', () => {
    expect(distributed('EM000000000001CA', 'Emile', 'https://www.emileps.com/'))
      .toMatchObject({ delivery_carrier: 'emile', delivery_tracking_number: 'EM000000000001CA' });
  });

  it('names the network a bare brand or a site\'s host names when the reference is that network\'s', () => {
    // Public samples from the carriers' numbers.json: YWE's, DHL Paket's, J&T Australia's and a USPS package number.
    expect(distributed('YWE00001563351639', 'YANWEN', 'https://www.yanwenexpress.com/').delivery_carrier).toBe('ywe');
    expect(distributed('00340434633751428115', 'DHL', 'www.dhl.de').delivery_carrier).toBe('dhl');
    expect(distributed('JTAU999999999980', 'J&T', 'https://www.jtexpress.au/home/').delivery_carrier).toBe('j-and-t-au');
    // UPS hands its lightest parcels to USPS under a USPS package number.
    expect(distributed('92612926998410543492584200', 'UPS', 'https://www.ups.com/us/en/home').delivery_carrier).toBe('usps');
    expect(distributed('92612926998410543492584200', 'Example Post', 'https://www.example.com/').delivery_carrier).toBeUndefined();
    expect(distributed('00340434633751428115', 'J&T', 'https://www.jtexpress.au/home/').delivery_carrier).toBeUndefined();
  });

  it('names the partner its scans name by their place when the notes name none', () => {
    const scanned = (place: string) => {
      const $ = load(fixture());
      // iMile's public sample from its numbers.json.
      $('.cx_top_nr').each((_, element) => { $(element).children('.colFlex').eq(1).html('6091326033397<a></a>'); });
      $('.czhaodl dl').each((_, list) => { $(list).prepend('<dt>2026-03-05</dt><dd><p class="timePoint">08:00:00 [GMT+01]</p>'
        + `<div class="cz_c"><img src="${NONE_ICON}"></div><div class="cz_r"><h6>[${place}]</h6><h6>Received.</h6></div></dd>`); });
      return parse($.html(), NUMBER);
    };
    expect(scanned('iMile Köln DC Center')).toMatchObject({ delivery_carrier: 'imile', delivery_tracking_number: '6091326033397' });
    expect(scanned('Köln DC Center').delivery_carrier).toBeUndefined();
  });

  it("hands an import into New Zealand under a courier's label to Freightways Global, unless the notes name another", () => {
    const bound = (country: string, notes = '') => {
      const $ = load(fixture());
      $('.cx_top_nr').each((_, element) => {
        const columns = $(element).children('.colFlex');
        columns.eq(1).html('NZC999000107<a></a>'); columns.eq(3).text(country);
      });
      $('.cx_lb').append(notes);
      return parse($.html(), NUMBER);
    };
    expect(bound('NZ')).toMatchObject({ destination_country: 'NZ', delivery_carrier: 'freightways-global', delivery_tracking_number: 'NZC999000107' });
    expect(bound('AU').delivery_carrier).toBeUndefined();
    expect(bound('NZ', '<div class="addNotes"><p>Distributor: Example Post</p></div>').delivery_carrier).toBeUndefined();
    for (const wording of ['Customs cleared in NZ', 'Handed over to final mile carrier.', 'Your parcel is in transit to delivery depot', 'CBIN Internal Code Only',
      'Arrival at Destination Facility']) {
      expect(yanwenStatus(wording), wording).toMatchObject({ stage: 'in_transit' });
    }
  });

  it('gives a postcode its own part of a scan\'s place, and keeps PINs and door numbers in the wording', () => {
    const $ = load(fixture());
    $('.czhaodl').each((_, timeline) => {
      const rows = $(timeline).find('dd');
      rows.eq(0).find('h6').first().text('[Z9Z 9Z9, Example Town, ZZ]');
      rows.eq(0).find('h6').last().text('Delivered in the mailbox , PIN: 0000 , Door NO: 00. If you have any questions, please contact Example.');
      rows.eq(1).find('h6').first().text('[EXAMPLE TOWN, ZZ 00000]');
      rows.eq(2).find('h6').first().text('[Example Town,ZZ,00000-0000,US]');
    });
    const result = parse($.html(), NUMBER);
    expect(result.events?.slice(0, 3).map((event) => event.location)).toEqual(['Example Town, ZZ, Z9Z 9Z9', 'EXAMPLE TOWN, ZZ, 00000', 'Example Town, ZZ, 00000-0000, US']);
    $('.czhaodl').each((_, timeline) => { $(timeline).find('dd').eq(0).find('h6').first().text('[Not Available]'); });
    expect(parse($.html(), NUMBER).events?.[0]!.location).toBe('');
    $('.czhaodl').each((_, timeline) => { $(timeline).find('dd').eq(0).find('h6').first().text('[AA]'); });
    expect(parse($.html(), NUMBER).events?.[0]!.location).toBe('');
    // A scan stored with the placeholder as its place keeps its row.
    const incoming = { stage: 'in_transit', description: 'Arrived at delivery centre', location: '', providerCode: '' };
    expect(sameInstantIdentityPolicy.matches?.(incoming, { ...incoming, location: 'Not Available' })).toBe(true);
    expect(sameInstantIdentityPolicy.matches?.(incoming, { ...incoming, location: 'AA' })).toBe(true);
    // The same scan stored at Yanwen's own offset, an hour ahead of the last mile's.
    expect(sameInstantIdentityPolicy.matches?.(incoming, { ...incoming })).toBe(true);
    expect(sameInstantIdentityPolicy.matchWallClock).toBe(true);
    expect(sameInstantIdentityPolicy.matches?.(incoming, { ...incoming, location: 'Example Town' })).toBe(false);
    expect(sameInstantIdentityPolicy.matches?.(incoming, { ...incoming, location: 'Not Available', description: 'Delivered' })).toBe(false);
    expect(result.last_status_text).toBe('Delivered in the mailbox , PIN: 0000 , Door NO: 00. If you have any questions, please contact Example.');
    expect(result.status).toBe('delivered');
    expect(yanwenStatus('Delivered., PIN: 0000 , Door NO: 00')?.stage).toBe('delivered');
    expect(statusMap.stage(null, normalizeStatusWording('Delivered., PIN: 0000 , Door NO: 00'))).toBe('delivered');
    // A partner's scan in other capitals reads as the map's own wording, as the status map reads it.
    for (const wording of ['CLEARED CUSTOMS', 'Arrived at Destination Airport']) {
      expect(yanwenStatus(wording), wording).toEqual({ status: 'in_transit', stage: 'in_transit' });
    }
    // USPS taking the parcel over mid-route is a hand-over, not the parcel's acceptance.
    expect(yanwenStatus('SHIPMENT ACCEPTED BY USPS')).toEqual({ status: 'in_transit', stage: 'in_transit' });
    // Back at the terminal after a missed round: the attempt stands, not a plain arrival.
    expect(yanwenStatus('Arrived at Terminal Location,Missed Delivery')).toEqual({ status: 'exception', stage: 'failed_attempt' });
    // The partner's missed delivery, whatever reason its brackets give.
    for (const wording of ['Your shipment delivery attempt failed [Recipient not at home]',
      'Your shipment delivery attempt failed [Recipient requested to change delivery date/time]']) {
      expect(yanwenStatus(wording), wording).toEqual({ status: 'exception', stage: 'failed_attempt' });
      expect(statusMap.stage(null, normalizeStatusWording(wording)), wording).toBe('failed_attempt');
    }
  });

  it('drops the UTC copy of a relayed history and keeps each local scan with its place', () => {
    const result = history([
      ['2026-03-06', '16:47:56 [GMT-04]', '', 'Delivered, In/At Mailbox', 'LM40'],
      ['2026-03-06', '12:47:56 [GMT-04]', 'EXAMPLE TOWN, ZZ', 'Delivered, In/At Mailbox', 'LM40'],
      ['2026-03-06', '10:10:00 [GMT-04]', 'EXAMPLE TOWN, ZZ', 'Out for Delivery'],
      ['2026-03-06', '06:10:00 [GMT-04]', '', 'Out for Delivery'],
      ['2026-03-05', '04:00:00 [GMT-04]', '', 'In Transit to Next Facility'],
      ['2026-03-05', '00:00:00 [GMT-04]', '', 'In Transit to Next Facility'],
      ['2026-03-04', '21:11:42 [GMT-05]', 'EXAMPLE CITY, ZZ', 'Accepted at USPS Origin Facility'],
      ['2026-03-04', '16:11:42 [GMT-05]', 'EXAMPLE CITY, ZZ', 'Accepted at USPS Origin Facility'],
      ['2026-03-02', '14:00:00 [GMT+08]', '', 'Yanwen Pickup Scan'],
    ]);
    expect(result).toMatchObject({ status: 'delivered', last_update: '2026-03-06T12:47:56-04:00', delivered_at: '2026-03-06T12:47:56-04:00' });
    // USPS dates its "In Transit to Next Facility" by its day alone, which the local copy gives at midnight.
    expect(result.events?.map((event) => [event.time ?? event.local_time, event.location])).toEqual([
      ['2026-03-06T12:47:56-04:00', 'EXAMPLE TOWN, ZZ'], ['2026-03-06T06:10:00-04:00', 'EXAMPLE TOWN, ZZ'], ['2026-03-05', ''],
      ['2026-03-04T16:11:42-05:00', 'EXAMPLE CITY, ZZ'], ['2026-03-02T14:00:00+08:00', ''],
    ]);
    // The copy carries the UTC wall clock, so under an eastern offset it reads early.
    expect(history([
      ['2026-03-03', '10:00:00 [GMT+08]', 'Example facility', 'Arrived at domestic terminal station'],
      ['2026-03-03', '02:00:00 [GMT+08]', '', 'Arrived at domestic terminal station'],
    ]).events?.map((event) => [event.time, event.location])).toEqual([['2026-03-03T10:00:00+08:00', 'Example facility']]);
  });

  it('places the domestic terminal in China, where the parcel leaves from, unless the scan names its place', () => {
    const result = history([
      ['2026-03-04', '10:00:00 [GMT+08]', 'Example facility', 'Arrived at domestic terminal station'],
      ['2026-03-03', '10:00:00 [GMT+08]', '', 'Arrived at domestic terminal station'],
      ['2026-03-03', '04:57:00 [GMT+08]', '', 'Yanwen facility - Outbound'],
    ], undefined, 'US');
    expect(result.events?.map((event) => [event.time, event.location, event.stage])).toEqual([
      ['2026-03-04T10:00:00+08:00', 'Example facility', 'in_transit'], ['2026-03-03T10:00:00+08:00', 'China', 'in_transit'],
      ['2026-03-03T04:57:00+08:00', '', 'in_transit'],
    ]);
    // A row stored without the place gains it.
    const scan = { stage: 'in_transit', description: 'Arrived at domestic terminal station', location: '', providerCode: '' };
    expect(sameInstantIdentityPolicy.matches?.({ ...scan, location: 'China' }, scan)).toBe(true);
  });

  it("reads the last mile's scans stated an hour ahead of the destination's clock on that clock", () => {
    const rows: Row[] = [
      ['2026-12-09', '11:15:30 [GMT+01]', 'EXAMPLE TOWN', 'Delivered by', 'LM40'],
      ['2026-12-09', '02:20:10 [GMT+01]', 'EXAMPLE CENTRE', 'Item Received'],
      ['2026-12-06', '18:30:00 [GMT+00]', '', 'Batch delivery to carrier', 'LH40'],
      ['2026-12-05', '12:00:00 [GMT+01]', 'EXAMPLE HUB', 'Arrived at transit hub'],
      ['2026-12-01', '11:58:40 [GMT+08]', 'Example facility', 'Arrived at domestic terminal station'],
    ];
    const times = (country: string, scans = rows) => history(scans, undefined, country).events?.map((event) => event.time);
    // The United Kingdom is on +00:00 in December: its last mile's scans keep their wall clock; a scan before the hand-over stays.
    expect(times('GB')).toEqual(['2026-12-09T11:15:30+00:00', '2026-12-09T02:20:10+00:00', '2026-12-06T18:30:00Z', '2026-12-05T12:00:00+01:00', '2026-12-01T11:58:40+08:00']);
    expect(history(rows, undefined, 'GB')).toMatchObject({ status: 'delivered', delivered_at: '2026-12-09T11:15:30+00:00' });
    // The same stamps are Germany's own offset, and a country with several zones names none for towns the places don't know.
    expect(times('DE')?.slice(0, 2)).toEqual(['2026-12-09T11:15:30+01:00', '2026-12-09T02:20:10+01:00']);
    expect(times('US')?.slice(0, 2)).toEqual(['2026-12-09T11:15:30+01:00', '2026-12-09T02:20:10+01:00']);
    // There a scan's town gives the clock: Ontario is on -05:00 and Nova Scotia on -04:00 in December.
    const canada = history([
      ['2026-12-20', '15:05:00 [GMT-03]', 'HALIFAX', 'Item out for delivery'],
      ['2026-12-20', '02:17:59 [GMT-04]', 'KITCHENER', 'Item processed'],
      ['2026-12-16', '15:36:00 [GMT-05]', '', 'Batch delivery to carrier', 'LH40'],
    ], undefined, 'CA').events;
    expect(canada?.map((event) => [event.time, event.time_zone, event.time_zone_basis])).toEqual([
      ['2026-12-20T15:05:00-04:00', 'America/Halifax', 'place'],
      ['2026-12-20T02:17:59-05:00', 'America/Toronto', 'place'],
      ['2026-12-16T15:36:00-05:00', undefined, undefined],
    ]);
    // YWE's scans are at the instant its own tracker gives, whose offset is no hour ahead at a town on Central time.
    const central: Row[] = [
      ['2026-12-20', '08:15:00 [GMT-05]', 'Oklahoma City, OK, US', 'Parcel is out for delivery.'],
      ['2026-12-16', '15:36:00 [GMT-05]', '', 'Batch delivery to carrier', 'LH40'],
    ];
    expect(history(central, undefined, 'US').events![0]).toMatchObject({ time: '2026-12-20T08:15:00-06:00', time_zone: 'America/Chicago' });
    expect(history(central, undefined, 'US', 'YWE00001563351639').events![0]!.time).toBe('2026-12-20T08:15:00-05:00');
    // A row without a place at the instant of such a scan goes with it, and the delivering post's own notices keep their
    // wall clock on the post's clock, before the hand-over too. Another partner's row without a place stays.
    expect(times('CA', [
      ['2026-12-08', '03:29:57 [GMT-04]', '', 'EXPECTED DELIVERY DATE UPDATED'],
      ['2026-12-08', '03:29:57 [GMT-04]', 'KITCHENER', 'ITEM PROCESSED'],
      ['2026-12-07', '16:24:00 [GMT-04]', '', 'EXPECTED DELIVERY DATE UPDATED'],
      ['2026-12-07', '11:02:00 [GMT-04]', '', 'Scanned arrived at example hub'],
      ['2026-12-06', '07:20:00 [GMT-05]', '', 'Batch delivery to carrier', 'LH40'],
      ['2026-12-04', '05:26:52 [GMT-04]', '', 'ELECTRONIC INFORMATION SUBMITTED BY SHIPPER'],
    ])).toEqual(['2026-12-08T03:29:57-05:00', '2026-12-08T03:29:57-05:00', '2026-12-07T16:24:00-05:00', '2026-12-07T11:02:00-04:00',
      '2026-12-06T07:20:00-05:00', '2026-12-04T05:26:52-05:00']);
    // OCK's line to Canada comes without the hand-over, its notices with a town. What Yanwen states on Beijing's clock or
    // in UTC stays, and without OCK's number the same rows do.
    const ock: Row[] = [
      ['2026-12-22', '10:05:05 [GMT-04]', 'KITCHENER CA', 'EXPECTED DELIVERY DATE UPDATED'],
      ['2026-12-22', '03:58:43 [GMT-04]', 'KITCHENER CA', 'Arrive Transithub'],
      ['2026-12-20', '18:10:58 [GMT-04]', 'CA', 'Warehouse handover, awaiting scanning, extraction, and internet access'],
      ['2026-12-20', '16:10:31 [GMT+00]', 'KENNEDY CA', 'Customs Clearance Completed'],
      ['2026-12-19', '05:57:00 [GMT-04]', '', 'Arrived at destination airport'],
      ['2026-12-17', '03:39:00 [GMT+08]', '', 'Next stop destination airport'],
    ];
    expect(history(ock, undefined, 'CA', 'OCK99999999971').events?.map((event) => event.time)).toEqual(['2026-12-22T10:05:05-05:00', '2026-12-22T03:58:43-05:00',
      '2026-12-20T18:10:58-05:00', '2026-12-20T16:10:31Z', '2026-12-19T05:57:00-05:00', '2026-12-17T03:39:00+08:00']);
    expect(times('CA', ock)?.at(-2)).toBe('2026-12-19T05:57:00-04:00');
    expect(times('DE', [['2026-12-16', '12:45:19 [GMT+02]', '', 'The shipment is in transit to DHL'],
      ['2026-07-16', '12:45:19 [GMT+02]', '', 'The shipment is in transit to DHL']])).toEqual(['2026-12-16T12:45:19+01:00', '2026-07-16T12:45:19+02:00']);
    // DHL's round comes the same way.
    expect(times('DE', [['2026-12-16', '09:20:30 [GMT+02]', '', 'The shipment has been loaded onto the delivery vehicle']])).toEqual(['2026-12-16T09:20:30+01:00']);
    expect(statusMap.stage(null, normalizeStatusWording('The shipment has been loaded onto the delivery vehicle'))).toBe('out_for_delivery');
    // iMile's plain rows in Australia come at +00:00 with the digits of Brisbane's clock, on which its bracketed rows are stated.
    const imile: Row[] = [
      ['2026-12-17', '22:33:33 [GMT+00]', 'Coffs Harbour Station', 'Out for delivery'],
      ['2026-12-17', '15:59:54 [GMT+00]', 'Brisbane Center', 'On the way'],
      ['2026-12-17', '09:38:33 [GMT+00]', 'Brisbane Center', 'Your package has been handed over to the courier supplier'],
      ['2026-12-16', '15:36:00 [GMT+00]', '', 'Airport shipment pickup', 'LH30'],
    ];
    expect(times('AU', imile)).toEqual(['2026-12-17T22:33:33+10:00', '2026-12-17T15:59:54+10:00', '2026-12-16T15:36:00Z', '2026-12-17T09:38:33+10:00']
      .sort((one, other) => Date.parse(other) - Date.parse(one)));
    // Without iMile's hand-over in it, the history is another line's.
    expect(times('AU', imile.slice(0, 2))).toEqual(['2026-12-17T22:33:33Z', '2026-12-17T15:59:54Z']);
    // Morning Global's steps come at the destination's offset, cut to whole hours, with the digits of China's clock up to the flight.
    const morning: Row[] = [
      ['2026-12-09', '10:20:00 [GMT+05]', '', 'Delivered', 'LM40'],
      ['2026-12-08', '09:15:30 [GMT+05]', '', 'Customs Clearance Begins'],
      ['2026-12-07', '23:10:00 [GMT+05]', '', 'Arrive Destination', 'LH30'],
      ['2026-12-07', '19:40:00 [GMT+05]', '', 'Flight Departure to Destination'],
      ['2026-12-04', '11:05:09 [GMT+05]', '', 'Depart Hub', 'LH20'],
      ['2026-12-04', '08:30:00 [GMT+08]', '', 'Yanwen facility - Outbound'],
    ];
    expect(times('LK', morning)).toEqual(['2026-12-09T10:20:00+05:30', '2026-12-08T09:15:30+05:30', '2026-12-07T23:10:00+05:30', '2026-12-07T19:40:00+08:00',
      '2026-12-04T11:05:09+08:00', '2026-12-04T08:30:00+08:00']);
    // The same words on another line keep its clock.
    expect(times('LK', morning.slice(0, 2))).toEqual(['2026-12-09T10:20:00+05:00', '2026-12-08T09:15:30+05:00']);
    // Swiss Post's scans of a letter to Switzerland too. Its notice of the letter, and the close of the posting list at the
    // same digits, are on the sender's Beijing clock, before the posting they announce.
    const letter: Row[] = [
      ['2026-12-10', '15:20:41 [GMT+02]', '', 'Sorting - forwarding'],
      ['2026-12-10', '14:50:41 [GMT+02]', '', 'Completion of customs clearance process'],
      ['2026-12-10', '14:50:41 [GMT+02]', '', 'Arrival in destination country'],
      ['2026-12-10', '14:36:22 [GMT+01]', '', 'Batch delivery to carrier', 'LH40'],
      ['2026-12-07', '15:30:12 [GMT+01]', '', 'Closure posting list'],
      ['2026-12-07', '15:30:12 [GMT+02]', '', 'Your shipment will shortly be handed over to the Swiss Post'],
      ['2026-12-07', '09:15:08 [GMT+02]', '', 'Time at which your consignment was mailed'],
    ];
    expect(times('CH', letter)).toEqual(['2026-12-10T15:20:41+01:00', '2026-12-10T14:50:41+01:00', '2026-12-10T14:50:41+01:00', '2026-12-10T14:36:22+01:00',
      '2026-12-07T09:15:08+01:00', '2026-12-07T15:30:12+08:00', '2026-12-07T15:30:12+08:00']);
    // Without the notice the close keeps its offset, and another country's line keeps the scans' words on its own.
    expect(times('CH', [letter[4]!])).toEqual(['2026-12-07T15:30:12+01:00']);
    expect(times('DE', [letter[0]!])).toEqual(['2026-12-10T15:20:41+02:00']);
    // Royal Mail's notice of the sender's parcel comes an hour ahead too, on the way to the United Kingdom, and in July on its own clock.
    expect(times('GB', [['2026-12-02', '09:41:07 [GMT+01]', '', 'Sender has despatched item'], ['2026-07-02', '09:41:07 [GMT+01]', '', 'Sender has despatched item']]))
      .toEqual(['2026-12-02T09:41:07+00:00', '2026-07-02T09:41:07+01:00']);
    // PostNL's come at +00:00 with the digits PostNL gives on Amsterdam's clock; the hand-over beside them keeps its instant.
    const postNl: Row[] = [
      ['2026-12-17', '18:47:00 [GMT+00]', '', 'The item is processed at the PostNL sorting center'],
      ['2026-12-17', '16:07:00 [GMT+00]', '', 'Consignment received at the PostNL Acceptance Centre'],
      ['2026-12-16', '19:34:00 [GMT+00]', '', 'The shipment is handed over in bulk, final acceptance of the item to be confirmed'],
      ['2026-12-16', '17:48:56 [GMT+00]', '', 'Pick up by local carrier at destination port'],
      ['2026-12-16', '15:24:00 [GMT+00]', '', 'The freight handler collected the shipment at the airport'],
      ['2026-12-16', '11:44:00 [GMT+00]', '', 'The item is ready for shipment'],
      ['2026-07-16', '09:44:00 [GMT+00]', '', 'The item is pre-advised to PostnL'],
    ];
    expect(times('BA', postNl)).toEqual(['2026-12-17T18:47:00+01:00', '2026-12-17T16:07:00+01:00', '2026-12-16T19:34:00+01:00',
      '2026-12-16T17:48:56Z', '2026-12-16T15:24:00+01:00', '2026-12-16T11:44:00+01:00', '2026-07-16T09:44:00+02:00']);
    expect(times('GB', [['2026-12-16', '11:44:00 [GMT+00]', '', 'The item is ready for shipment']])).toEqual(['2026-12-16T11:44:00Z']);
    // A delivery under its icon that names no place, where one zone serves the whole country.
    const delivery: Row = ['2026-12-23', '11:05:12 [GMT+02]', '', 'Delivered to the mailbox/letter box', 'LM40'];
    expect(times('CH', [delivery])).toEqual(['2026-12-23T11:05:12+01:00']);
    expect(times('GR', [delivery])).toEqual(['2026-12-23T11:05:12+02:00']);
    expect(times('CA', [['2026-12-23', '11:05:12 [GMT-04]', '', 'Delivered', 'LM40']])).toEqual(['2026-12-23T11:05:12-04:00']);
    // Norway under +02:00 in December, after a hand-over on its own offset.
    expect(times('NO', [
      ['2026-12-09', '12:26:43 [GMT+02]', 'EXAMPLE TOWN', 'Parcel has been received'],
      ['2026-12-08', '14:00:00 [GMT+01]', '', 'Batch delivery to carrier', 'LH40'],
    ])).toEqual(['2026-12-09T12:26:43+01:00', '2026-12-08T14:00:00+01:00']);
    // In July +02:00 is Norway's own offset, and without the hand-over nothing says the scan is the last mile's.
    expect(times('NO', [['2026-07-09', '12:26:43 [GMT+02]', 'EXAMPLE TOWN', 'Parcel has been received'], ['2026-07-08', '14:00:00 [GMT+02]', '', 'Batch delivery to carrier', 'LH40']])?.[0])
      .toBe('2026-07-09T12:26:43+02:00');
    expect(times('NO', [['2026-12-09', '12:26:43 [GMT+02]', 'EXAMPLE TOWN', 'Parcel has been received']])).toEqual(['2026-12-09T12:26:43+02:00']);
  });

  it("drops Canada Post's later copy on Beijing's clock and keeps the scan of the town", () => {
    const result = history([
      ['2026-12-18', '12:38:13 [GMT-07]', 'EXAMPLE TOWN', 'Delivered', 'LM40'],
      ['2026-12-18', '22:07:58 [GMT+08]', 'EXAMPLE TOWN', 'Item out for delivery'],
      ['2026-12-18', '06:07:58 [GMT-07]', 'EXAMPLE TOWN', 'Item out for delivery'],
      ['2026-12-18', '03:38:36 [GMT+08]', 'EXAMPLE DEPOT', 'Item processed'],
      ['2026-12-18', '02:19:00 [GMT+08]', 'EXAMPLE CITY', 'Item was released by Customs and is now with Canada Post for processing'],
      ['2026-12-18', '02:19:00 [GMT+08]', 'EXAMPLE CITY', 'Expected delivery date updated'],
      ['2026-12-17', '10:19:00 [GMT-07]', 'EXAMPLE CITY', 'Item was released by Customs and is now with Canada Post for processing'],
      ['2026-12-17', '08:42:00 [GMT-08]', '', 'Batch delivery to carrier', 'LH40'],
      ['2026-12-08', '09:34:34 [GMT+08]', '', 'Arrived at domestic terminal station'],
    ], undefined, 'CA');
    expect(result).toMatchObject({ status: 'delivered', delivered_at: '2026-12-18T12:38:13-07:00' });
    // A sorting scan on Beijing's clock alone keeps it at a depot the places don't know, and the notice beside a copy goes with the scan kept.
    expect(result.events?.map((event) => [event.time, event.description])).toEqual([
      ['2026-12-18T12:38:13-07:00', 'Delivered'], ['2026-12-18T06:07:58-07:00', 'Item out for delivery'],
      ['2026-12-18T03:38:36+08:00', 'Item processed'], ['2026-12-17T10:19:00-07:00', 'Expected delivery date updated'],
      ['2026-12-17T10:19:00-07:00', 'Item was released by Customs and is now with Canada Post for processing'],
      ['2026-12-17T08:42:00-08:00', 'Batch delivery to carrier'], ['2026-12-08T09:34:34+08:00', 'Arrived at domestic terminal station'],
    ]);
  });

  it("reads Canada Post's sorting in British Columbia under Beijing's offset alone on the town's clock, and its notices with the scan they follow", () => {
    const rows = (parcel: Parameters<typeof history>[0], country = 'CA') => history(parcel, undefined, country).events?.map((event) => [event.time, event.location ?? '', event.description]);
    expect(rows([
      ['2026-12-18', '06:20:30 [GMT+08]', '', 'Expected delivery date updated'],
      ['2026-12-18', '05:20:30 [GMT+08]', 'BURNABY', 'Item processed'],
      ['2026-12-17', '12:15:00 [GMT-07]', 'VANCOUVER', 'Item was released by Customs and is now with Canada Post for processing'],
      ['2026-12-10', '18:40:10 [GMT+08]', '', 'Expected delivery date updated'],
      ['2026-12-10', '18:40:10 [GMT+08]', '', 'Electronic information submitted by shipper'],
      ['2026-12-10', '17:40:10 [GMT+08]', '', 'Electronic information submitted by shipper'],
    ])).toEqual([
      ['2026-12-17T16:20:30-07:00', '', 'Expected delivery date updated'],
      ['2026-12-17T16:20:30-07:00', 'BURNABY', 'Item processed'],
      ['2026-12-17T12:15:00-07:00', 'VANCOUVER', 'Item was released by Customs and is now with Canada Post for processing'],
      ['2026-12-10T17:40:10+08:00', '', 'Expected delivery date updated'],
      ['2026-12-10T17:40:10+08:00', '', 'Electronic information submitted by shipper'],
    ]);
    // Elsewhere in Canada the label is the depot's own offset, and Yanwen's instant stands.
    expect(rows([['2026-12-18', '05:20:30 [GMT+08]', 'WINNIPEG', 'Item processed']])).toEqual([['2026-12-18T05:20:30+08:00', 'WINNIPEG', 'Item processed']]);
    // Yanwen's own rows an hour apart, and a notice with nothing an hour before it, keep their times.
    expect(rows([
      ['2026-12-10', '18:40:10 [GMT+08]', '', 'Yanwen facility - Outbound'],
      ['2026-12-10', '17:40:10 [GMT+08]', '', 'Yanwen Pickup Scan'],
      ['2026-12-10', '16:10:10 [GMT+08]', '', 'Electronic information submitted by shipper'],
    ])?.map(([time]) => time)).toEqual(['2026-12-10T18:40:10+08:00', '2026-12-10T17:40:10+08:00', '2026-12-10T16:10:10+08:00']);
  });

  it("keeps Emile's scans on Toronto's offset wherever the depot is", () => {
    const events = history([
      ['2026-12-18', '23:59:10 [GMT-05]', 'EDMONTON', 'TASK ASSIGNED'],
      ['2026-12-18', '12:10:00 [GMT-05]', 'CALGARY', 'Item processed'],
      ['2026-12-17', '08:42:00 [GMT-08]', '', 'Batch delivery to carrier', 'LH40'],
    ], undefined, 'CA').events;
    expect(events?.map((event) => event.time)).toEqual(['2026-12-18T23:59:10-05:00', '2026-12-18T12:10:00-06:00', '2026-12-17T08:42:00-08:00']);
  });

  it("reads the Spanish hub of a parcel bound for Portugal on Madrid's clock", () => {
    const events = history([
      ['2026-12-20', '04:23:26 [GMT+00]', 'Lisboa', 'Your shipment has been accepted by delivery carrier'],
      ['2026-12-18', '16:28:11 [GMT+00]', 'San Fernando de Henares', 'Your shipment has arrived at sorting center'],
      ['2026-12-16', '18:22:00 [GMT+00]', '', 'Batch delivery to carrier', 'LH40'],
    ], undefined, 'PT').events;
    expect(events?.map((event) => [event.time, event.time_zone])).toEqual([
      ['2026-12-20T04:23:26Z', undefined], ['2026-12-18T16:28:11+01:00', 'Europe/Madrid'], ['2026-12-16T18:22:00Z', undefined]]);
  });

  it("reads La Poste's relayed scans of a parcel bound for France on UTC's wall clock", () => {
    const rows: Row[] = [
      ['2026-10-26', '18:40:00 [GMT+01]', 'EXAMPLE PLATFORM', 'Transport to delivery centre'],
      ['2026-10-23', '13:36:53 [GMT+02]', 'EXAMPLE HUB', 'Arrived at destination'],
      ['2026-10-22', '22:41:26 [GMT+01]', '', 'Batch delivery to carrier', 'LH40'],
      ['2026-10-22', '09:05:00 [GMT+01]', '', 'Pick up by local carrier at destination port'],
      ['2026-10-20', '11:58:40 [GMT+08]', 'Example facility', 'Arrived at domestic terminal station'],
      ['2026-10-20', '00:57:10 [GMT+00]', 'Example manifest', 'Manifest created'],
    ];
    const times = (country?: string, scans = rows) => history(scans, undefined, country).events?.map((event) => event.time);
    // Placed scans without an icon under France's offset; Yanwen's own scans and other offsets stay.
    expect(times('FR')).toEqual(['2026-10-26T19:40:00+01:00', '2026-10-23T15:36:53+02:00', '2026-10-22T22:41:26+01:00',
      '2026-10-22T09:05:00+01:00', '2026-10-20T11:58:40+08:00', '2026-10-20T00:57:10Z']);
    expect(times('IT')?.slice(0, 2)).toEqual(['2026-10-26T18:40:00+01:00', '2026-10-23T13:36:53+02:00']);
    // France was on +02:00 on 22 October: a +01:00 stamp then is not France's offset.
    expect(times('FR', [['2026-10-22', '14:00:00 [GMT+01]', 'EXAMPLE HUB', 'Arrived at destination']])).toEqual(['2026-10-22T14:00:00+01:00']);
    // La Poste's own French sentences come on the local clock, as its delivery under the icon does.
    expect(times('FR', [
      ['2026-10-30', '10:30:38 [GMT+01]', 'EXAMPLE OFFICE', 'Votre colis est livré dans votre boite aux lettres.', 'LM40'],
      ['2026-10-30', '09:23:12 [GMT+01]', 'EXAMPLE OFFICE', 'Votre colis est sur son site de distribution. Nous le préparons pour le mettre en livraison.'],
      ['2026-10-30', '06:54:48 [GMT+01]', 'EXAMPLE OFFICE', 'Votre Colissimo est en cours de traitement sur le site de tri local.'],
      ['2026-10-22', '09:33:45 [GMT+02]', 'EXAMPLE SENDER', 'Votre Colissimo va bientôt nous être confié ! Il est en cours de préparation chez votre expéditeur.'],
    ])).toEqual(['2026-10-30T10:30:38+01:00', '2026-10-30T09:23:12+01:00', '2026-10-30T06:54:48+01:00', '2026-10-22T09:33:45+02:00']);
    // A history that also came on the local clock already lost its UTC copies.
    expect(times('FR', [['2026-10-23', '15:36:53 [GMT+02]', 'EXAMPLE HUB', 'Arrived at destination'],
      ['2026-10-23', '13:36:53 [GMT+02]', 'EXAMPLE HUB', 'Arrived at destination']])).toEqual(['2026-10-23T15:36:53+02:00']);
  });

  it('keeps repeated scans that are not one UTC copy of another', () => {
    const result = history([
      // A day apart rather than an offset apart.
      ['2026-03-06', '09:00:00 [GMT-04]', 'EXAMPLE TOWN, ZZ', 'Out for Delivery'],
      ['2026-03-05', '09:00:00 [GMT-04]', 'EXAMPLE TOWN, ZZ', 'Out for Delivery'],
      // An offset apart, but in two places, under two icons or under two offsets.
      ['2026-03-04', '22:00:00 [GMT-04]', 'EXAMPLE CITY, ZZ', 'Departed USPS Regional Facility'],
      ['2026-03-04', '18:00:00 [GMT-04]', 'OTHER CITY, ZZ', 'Departed USPS Regional Facility'],
      ['2026-03-04', '12:00:00 [GMT-04]', '', 'Synthetic batch scan', 'LH40'],
      ['2026-03-04', '08:00:00 [GMT-04]', '', 'Synthetic batch scan'],
      ['2026-03-03', '21:00:00 [GMT-04]', '', 'Synthetic hub scan'],
      ['2026-03-03', '16:00:00 [GMT-05]', '', 'Synthetic hub scan'],
      // Three in a row an offset apart: no single pairing is sure.
      ['2026-03-03', '08:00:00 [GMT-04]', '', 'In Transit to Next Facility'],
      ['2026-03-03', '04:00:00 [GMT-04]', '', 'In Transit to Next Facility'],
      ['2026-03-03', '00:00:00 [GMT-04]', '', 'In Transit to Next Facility'],
      ['2026-03-02', '14:00:00 [GMT+08]', '', 'Yanwen Pickup Scan'],
    ]);
    expect(result.events).toHaveLength(12);
  });

  it("reads a partner's scans past their country's code, and a scan of the code alone as the stage before it", () => {
    for (const [wording, stage] of [['UA.Delivered to customs terminal', 'customs'], ['HK.He left the airport', 'in_transit'],
      ['UA.In the New Post Office', 'ready_for_pickup'], ['UA.Sent to storage', 'exception'], ['Delivery is not possible', 'exception'],
      ['Parcel accepted in the unclaimed cargo area', 'exception']] as const) {
      expect(yanwenStatus(wording)?.stage, wording).toBe(stage);
      expect(statusMap.stage(null, normalizeStatusWording(wording)), wording).toBe(stage);
    }
    // Only a code joined to the words: a spaced abbreviation stays.
    expect(yanwenStatus('UA. Sent to storage')).toBeUndefined();
    const result = history([
      ['2026-03-10', '12:10:28 [GMT+00]', 'UA EXAMPLE', 'UA.'],
      ['2026-03-10', '12:04:17 [GMT+00]', 'UA EXAMPLE', 'Parcel accepted in the unclaimed cargo area'],
      ['2026-03-08', '06:10:38 [GMT+00]', 'UA EXAMPLE', 'Delivery is not possible'],
      ['2026-03-01', '11:18:05 [GMT+00]', 'UA EXAMPLE', 'UA.In the New Post Office'],
      ['2026-02-27', '09:40:22 [GMT+00]', '', 'UA.Delivered to customs terminal'],
    ], '投递失败');
    // The code alone names no stage: it keeps its place and the stage of the scan before it, which gives the status.
    expect(result.events?.map((event) => event.stage)).toEqual(['exception', 'exception', 'exception', 'ready_for_pickup', 'customs']);
    expect(result.events?.[0]).toMatchObject({ description: 'UA.', location: 'UA EXAMPLE', stage_source: 'none' });
    expect(result).toMatchObject({ status: 'exception', current_stage: 'exception', last_status_text: 'Parcel accepted in the unclaimed cargo area' });
  });

  it("reads USPS's relayed facility scans on the way to the delivering office as transit", () => {
    for (const wording of ['Arrived at USPS Facility', 'Departed USPS Facility', 'Arrived at USPS Regional Facility', 'Departed USPS Regional Facility',
      'Arrived at USPS Regional Destination Facility']) {
      expect(yanwenStatus(wording)?.stage, wording).toBe('in_transit');
      expect(statusMap.stage(null, normalizeStatusWording(wording)), wording).toBe('in_transit');
    }
  });

  it("reads USPS's round that ends with the next one booked as a failed attempt, as USPS's own map does", () => {
    const wording = 'Redelivery Scheduled for Next Business Day';
    expect(yanwenStatus(wording)?.stage).toBe('failed_attempt');
    for (const carrier of ['yanwen', 'usps']) {
      expect(statusMapAnswer({ carrier, providerCode: null, description: wording }), carrier).toEqual({ kind: 'mapped', stage: 'failed_attempt' });
    }
  });

  it("reads a destination agent's dotted codes: its import declaration as customs, the clearance and the release to the last mile as transit", () => {
    for (const [wording, stage] of [['customs.declared', 'customs'], ['customs.cleared', 'in_transit'], ['lastmile.released', 'in_transit']] as const) {
      expect(yanwenStatus(wording)?.stage, wording).toBe(stage);
      expect(statusMap.stage(null, wording), wording).toBe(stage);
    }
  });

  it("reads a partner's hand-over at a pickup point as the round's end and the shop's check-in as ready for pickup, as their coded copies", () => {
    for (const [wording, stage] of [
      ['Your package has been processed by the courier. We will notify you when it is ready for pickup at the point.', 'out_for_delivery'],
      ['Your shipment has arrived at parcelshop and you‘ll receive pickup instructions shortly', 'ready_for_pickup']] as const) {
      expect(yanwenStatus(wording)?.stage, wording).toBe(stage);
      expect(statusMap.stage(null, normalizeStatusWording(wording)), wording).toBe(stage);
    }
  });

  it("reads UPS's delay notice after a round that did not deliver as in transit, as UPS's own map reads its delays", () => {
    const wording = 'Your package may be delayed. We are adjusting delivery plans as quickly as possible.';
    expect(yanwenStatus(wording)).toEqual({ status: 'in_transit', stage: 'in_transit' });
    expect(statusMap.stage(null, normalizeStatusWording(wording))).toBe('in_transit');
    const result = history([
      ['2026-03-05', '06:20:00 [GMT-05]', '', wording],
      ['2026-03-04', '13:45:00 [GMT-05]', '', 'Out for Delivery'],
      ['2026-03-04', '02:10:00 [GMT-05]', '', 'Departed UPS Facility'],
    ], '运输途中');
    expect(result.events!.map((event) => [event.description, event.stage])).toEqual([
      [wording, 'in_transit'], ['Out for Delivery', 'out_for_delivery'], ['Departed UPS Facility', 'in_transit'],
    ]);
    expect(result).toMatchObject({ status: 'in_transit', current_stage: 'in_transit' });
  });

  it("reads the post office's receipt of a UPS Mail Innovations parcel as in transit, as UPS's own map does", () => {
    const wording = 'Shipment Received, Package Acceptance Pending';
    expect(statusMap.stage(null, normalizeStatusWording(wording))).toBe('in_transit');
    expect(history([
      ['2026-03-04', '08:20:00 [GMT-05]', '', wording],
      ['2026-03-02', '16:10:00 [GMT-05]', '', 'Departed UPS Facility'],
    ], '运输途中')).toMatchObject({ status: 'in_transit', current_stage: 'in_transit', last_status_text: wording });
  });

  it("reads a postal leg's posting as a handover, its arrival awaiting customs, and its delivery office", () => {
    for (const [wording, stage] of [['Item posted over the counter', 'in_transit'], ['International arrival - awaiting clearance', 'customs'],
      ['Dispatch out to domestic location', 'in_transit'], ['Item arrived at delivery office', 'in_transit']] as const) {
      expect(yanwenStatus(wording)?.stage, wording).toBe(stage);
      expect(statusMap.stage(null, normalizeStatusWording(wording)), wording).toBe(stage);
    }
  });

  it("reads a forwarder's Chinese line after the batch delivery as transit, its import clearance under way as customs, and a destination agent's intake and courier pickup as transit", () => {
    for (const [wording, stage] of [
      ['[示例仓] [Example] [Exampl] 进行处理，订单已操作入库', 'in_transit'], ['报关中', 'in_transit'], ['交接完成', 'in_transit'],
      ['干线航班起飞', 'in_transit'], ['干线航班落地', 'in_transit'], ['清关中', 'customs'], ['【示例国】清关完成', 'in_transit'],
      ['【示例国】派送到中心仓', 'in_transit'], ['【Sample INT】已做收件扫描，收件员是【Sa******】', 'in_transit'],
      ['快件在【Sample INT】装车,正发往【SAMPLE DC】', 'in_transit'], ['快件到达分拨中心【SAMPLE DC】', 'in_transit'],
      ['Received NOA', 'in_transit'], ['Vehicle Arrives at the cargo terminal', 'in_transit'], ['Inbound', 'in_transit'],
      ['Local Courier Pickup', 'in_transit'], ['Courier Pick-up', 'in_transit'], ['Parcel Pickup', 'in_transit'], ['Delivery Scan', 'out_for_delivery'], ['In Transit to Next Facility, Arriving Late', 'in_transit']] as const) {
      expect(yanwenStatus(wording)?.stage, wording).toBe(stage);
      expect(statusMap.stage(null, normalizeStatusWording(wording)), wording).toBe(stage);
    }
    // A row that only opens like the arrival names no stage.
    expect(yanwenStatus('快件到达分拨中心【SAMPLE DC】，等待派送')).toBeUndefined();
  });

  it("reads another line's warehouse, trunk haul and import clearance in Chinese, then its Philippine last mile, as the journey going on", () => {
    for (const [wording, stage, text] of [
      ['扫描入库', 'in_transit', 'arrived_facility'], ['包裹出库', 'in_transit', 'departed_facility'], ['交干', 'in_transit', 'collected_for_transport'],
      ['清关开始', 'customs', 'in_customs'], ['清关完成', 'in_transit', 'customs_cleared'],
      ['Handed Over to Last Mile: Event Generated From Sample Ops, EXA-WH', 'in_transit', 'handed_to_local_carrier'],
      ['Arrived at Transit Hub', 'in_transit', 'arrived_facility'], ['In Transit to Next Sorting Hub', 'in_transit', 'to_next_facility']] as const) {
      expect(yanwenStatus(wording)?.stage, wording).toBe(stage);
      expect(statusMap.stage(null, normalizeStatusWording(wording)), wording).toBe(stage);
      expect(scanTemplate('yanwen', { description: wording, stage })?.id, wording).toBe(text);
    }
  });

  it("reads China Post's flight in Yanwen's own English, and China Post's and Correios' rows as 17TRACK translates them, as those posts' maps do", () => {
    for (const [wording, stage] of [
      ['Airline receiving', 'in_transit'], ['Departure by airline', 'in_transit'], ['Aircraft arrival', 'in_transit'],
      ['Mail arrives at [Sample International Exchange Bureau, Sample Province]', 'in_transit'],
      ['The mail has been sorted and ready to be sent out in the Sample Business Department of Sample City', 'in_transit'],
      ['The mail leaves the [Sample Business Department of Sample City] and is being sent to [Sample International]', 'in_transit'],
      ['The mail leaves [Sample International Exchange Bureau] and is being sent to the next station', 'in_transit'],
      ['[Sample International Exchange Bureau] has been exported to the direct seal', 'in_transit'],
      ['Delivered to the carrier for transportation', 'in_transit'], ['Sent to export customs', 'customs'], ['Export Customs/Release', 'in_transit'],
      ['Posted object', 'in_transit'], ['Object received at the export unit in the country of origin', 'in_transit'],
      ['Object in transfer - please wait', 'in_transit'],
      ['Information sent for analysis by the customs authority/consenting bodies', 'customs']] as const) {
      expect(yanwenStatus(wording)?.stage, wording).toBe(stage);
      expect(statusMap.stage(null, normalizeStatusWording(wording)), wording).toBe(stage);
    }
    // China Post's two steps in the destination, then Australia Post's customs hold and its sorting.
    for (const [wording, stage] of [['Arrive at the place of delivery', 'in_transit'],
      ['Arrive at the processing center at the place of delivery', 'in_transit'],
      ['Arrived awaiting clearance (Inbound)', 'customs'], ['Item processed at sorting facility', 'in_transit']] as const) {
      expect(yanwenStatus(wording)?.stage, wording).toBe(stage);
      expect(statusMap.stage(null, normalizeStatusWording(wording)), wording).toBe(stage);
    }
    // An office's departure with another ending names no stage.
    expect(yanwenStatus('The mail leaves the [Sample Office] and is being sent back')).toBeUndefined();
  });

  it("reads China Post's domestic scans as China Post's map does, its receipt as Yanwen's hand-over and the security check's return as an exception", () => {
    for (const [wording, stage] of [['中国邮政已收取邮件', 'in_transit'], ['邮件到达【示例市处理中心】', 'in_transit'],
      ['邮件离开【示例市处理中心】，正在发往下一站', 'in_transit'], ['【示例市处理中心】退回，备注:安检退回', 'exception'],
      ['【示例市处理中心】已出口直封', 'in_transit'], ['出口海关/留存待验', 'customs']] as const) {
      expect(yanwenStatus(wording)?.stage, wording).toBe(stage);
      expect(statusMap.stage(null, normalizeStatusWording(wording)), wording).toBe(stage);
    }
    const result = history([
      ['2026-03-02', '22:14:47 [GMT+08]', '', '【示例市处理中心】已出口直封'],
      ['2026-03-02', '22:13:47 [GMT+08]', '', '【示例市处理中心】退回，备注:安检退回'],
    ], '运输途中');
    expect(result).toMatchObject({ status: 'in_transit', current_stage: 'in_transit' });
    expect(result.events?.map((event) => event.stage)).toEqual(['in_transit', 'exception']);
  });

  it("reads USPS's row of the label Yanwen had made on its mailer's clock, beside Yanwen's own", () => {
    const rows: Row[] = [
      ['2026-12-03', '20:10:12 [GMT+08]', '', 'Yanwen facility - Outbound'],
      ['2026-12-03', '06:41:00 [GMT-08]', 'EXAMPLE TOWN,ZZ', 'Shipping Label Created, USPS Awaiting Item'],
      ['2026-12-03', '18:41:33 [GMT+08]', '', 'shipping label created'],
      ['2026-12-03', '18:39:30 [GMT+08]', '', 'Yanwen Pickup Scan'],
    ];
    // Made up, a serial of zeros after the label service's Mailer ID.
    const read = (lastMile: string) => history(rows, '运输途中', 'US', lastMile).events?.map((event) => [event.description, event.stage, event.time]);
    expect(read('9200090416420000000005')).toEqual([
      ['Yanwen facility - Outbound', 'in_transit', '2026-12-03T20:10:12+08:00'],
      ['shipping label created', 'accepted', '2026-12-03T18:41:33+08:00'],
      ['Shipping Label Created, USPS Awaiting Item', 'accepted', '2026-12-03T06:41:00-04:00'],
      ['Yanwen Pickup Scan', 'accepted', '2026-12-03T18:39:30+08:00'],
    ]);
    // Another mailer's label keeps the offset Yanwen states.
    expect(read('9400100000000000000000')?.[0]).toEqual(['Shipping Label Created, USPS Awaiting Item', 'in_transit', '2026-12-03T06:41:00-08:00']);
  });

  it("keeps USPS's label notice on the stage before it, without its US place, and USPS's day-only step on its day", () => {
    const result = history([
      ['2026-03-07', '00:00:00 [GMT-05]', '', 'In Transit to Next Facility, Arriving On Time'],
      ['2026-03-07', '05:00:00 [GMT-05]', '', 'In Transit to Next Facility, Arriving On Time'],
      ['2026-03-06', '05:54:00 [GMT-05]', 'EXAMPLE CITY,ZZ', 'Arrived at USPS Regional Origin Facility'],
      ['2026-03-06', '05:09:00 [GMT-05]', 'EXAMPLE CITY,ZZ', 'Arrived at USPS Origin Facility'],
      ['2026-03-04', '12:21:29 [GMT+08]', '', 'Yanwen facility - Outbound'],
      ['2026-03-03', '13:41:00 [GMT-05]', 'EXAMPLE TOWN,ZZ', 'Shipping Label Created, USPS Awaiting Item'],
      ['2026-03-03', '11:44:30 [GMT+08]', '', 'Yanwen Pickup Scan'],
    ], '运输途中', 'US');
    expect(result.events?.map((event) => [event.description, event.stage, event.stage_source, event.location, event.time ?? event.local_time])).toEqual([
      ['In Transit to Next Facility, Arriving On Time', 'in_transit', undefined, '', '2026-03-07'],
      ['Arrived at USPS Regional Origin Facility', 'in_transit', undefined, 'EXAMPLE CITY,ZZ', '2026-03-06T05:54:00-05:00'],
      ['Arrived at USPS Origin Facility', 'in_transit', undefined, 'EXAMPLE CITY,ZZ', '2026-03-06T05:09:00-05:00'],
      ['Yanwen facility - Outbound', 'in_transit', undefined, '', '2026-03-04T12:21:29+08:00'],
      ['Shipping Label Created, USPS Awaiting Item', 'accepted', 'none', '', '2026-03-03T13:41:00-05:00'],
      ['Yanwen Pickup Scan', 'accepted', undefined, '', '2026-03-03T11:44:30+08:00'],
    ]);
    expect(result).toMatchObject({ last_update: null, last_update_local: '2026-03-07' });
    // Newest, the notice leaves the parcel where the pickup put it.
    const noticed = history([
      ['2026-03-03', '13:41:00 [GMT-05]', 'EXAMPLE TOWN,ZZ', 'Shipping Label Created, USPS Awaiting Item'],
      ['2026-03-03', '11:44:30 [GMT+08]', '', 'Yanwen Pickup Scan'],
    ], '运输途中', 'US');
    expect(noticed).toMatchObject({ current_stage: 'accepted', last_status_text: 'Shipping Label Created, USPS Awaiting Item' });
    expect(statusMap.stage(null, normalizeStatusWording('Shipping Label Created, USPS Awaiting Item'))).toBeUndefined();
    expect(statusMap.gaps?.map((gap) => gap.wording)).toContain(normalizeStatusWording('Shipping Label Created, USPS Awaiting Item'));
    // So is a last mile's label, written days after the flight at times: the parcel is not back at its acceptance.
    const labelled = history([
      ['2026-03-09', '08:30:00 [GMT+08]', '', 'shipping label created'],
      ['2026-03-08', '19:05:00 [GMT+08]', '', 'Port of departure - Departure'],
      ['2026-03-03', '11:45:30 [GMT+08]', '', 'shipping label created'],
      ['2026-03-03', '11:44:30 [GMT+08]', '', 'Yanwen Pickup Scan'],
    ], '运输途中', 'US');
    expect(labelled).toMatchObject({ status: 'in_transit', current_stage: 'in_transit' });
    expect(labelled.events?.map((event) => event.stage)).toEqual(['in_transit', 'in_transit', 'accepted', 'accepted']);
    expect(history([['2026-03-03', '11:45:30 [GMT+08]', '', 'shipping label created']], '运输途中', 'US').events?.map((event) => event.stage)).toEqual(['registered']);
    // DHL's record of the recipient's Packstation choice moves nothing either.
    const redirected = history([
      ['2026-03-03', '19:41:00 [GMT+01]', '', 'The recipient has selected a Packstation as the new delivery address.'],
      ['2026-03-03', '11:44:30 [GMT+08]', '', 'Yanwen Pickup Scan'],
    ], '运输途中', 'DE');
    expect(redirected).toMatchObject({ current_stage: 'accepted' });
    expect(redirected.events?.[0]).toMatchObject({ stage: 'accepted', stage_source: 'none' });
    expect(statusMap.gaps?.map((gap) => gap.wording)).toContain(normalizeStatusWording('The recipient has selected a Packstation as the new delivery address.'));
    // A step at another clock keeps it.
    expect(history([['2026-03-07', '07:29:00 [GMT-08]', '', 'In Transit to Next Facility']]).events?.[0]?.time).toBe('2026-03-07T07:29:00-08:00');
  });

  it("keeps a partner's record of the pre-advice reaching it, with its minute, on the stage before it", () => {
    const notice = '于 2026-03-06 14:22:10 收到预录单电子信息。';
    expect(yanwenStatus(notice)).toBeUndefined();
    expect(statusMap.stage(null, normalizeStatusWording(notice))).toBeUndefined();
    expect(statusMap.gapNote?.(null, normalizeStatusWording(notice))).toMatch(/moves nothing/);
    expect(statusMap.gapNote?.(null, normalizeStatusWording('于 2026-03-06 14:22:10 收到邮件'))).toBeUndefined();
  });

  it("keeps a forwarder's record of the last mile it booked, filled in or not, on the stage before it", () => {
    for (const notice of ['已预报. Tracking number：SAMPLE000001，Carrier：Example Post', '已预报. Tracking number：，Carrier：']) {
      expect(yanwenStatus(notice), notice).toBeUndefined();
      expect(statusMap.gapNote?.(null, normalizeStatusWording(notice)), notice).toMatch(/last-mile carrier/);
    }
  });

  it("keeps iMile's booked delivery day, with its day in angle brackets, on the stage before it", () => {
    const result = history([
      ['2026-03-07', '08:54:00 [GMT+01]', 'Example07', '【Example07】Dispatch task assigned to DA.'],
      ['2026-03-06', '13:49:00 [GMT+01]', '', 'Scheduled to <2026-03-07> .'],
      ['2026-03-06', '08:08:00 [GMT+01]', 'Example07', '【Example07】Arrived.'],
    ], '运输途中', 'DE');
    expect(result.events?.[1]).toMatchObject({ description: 'Scheduled to <2026-03-07> .', stage: 'in_transit', stage_source: 'none' });
    expect(yanwenStatus('Scheduled to <2026-03-07> .')).toBeUndefined();
    expect(statusMap.stage(null, normalizeStatusWording('Scheduled to <2026-03-07> .'))).toBeUndefined();
    expect(statusMap.gapNote?.(null, normalizeStatusWording('Scheduled to <2026-03-07> .'))).toMatch(/moves nothing/);
    // A sentence that only opens the same way is not the notice.
    expect(statusMap.gapNote?.(null, normalizeStatusWording('Scheduled to depart on the next planned movement'))).toBeUndefined();
  });

  it("keeps a partner's arrival rows relayed at its announcement's second, before Yanwen's pickup, on the registration", () => {
    const result = history([
      ['2026-10-31', '01:13:00 [GMT+08]', '', 'Yanwen facility - Outbound'],
      ['2026-10-30', '19:20:44 [GMT+08]', '', 'Yanwen Pickup Scan'],
      ['2026-10-30', '04:55:00 [GMT+01]', 'BE', 'Arrival at international depot'],
      ['2026-10-30', '04:55:00 [GMT+01]', 'Example, BE', 'Arrival at facilities'],
      ['2026-10-30', '04:55:00 [GMT+01]', 'BE', 'Item is announced / Landmark Global (bpost) received the information'],
      ['2026-10-29', '21:50:57 [GMT+08]', '', 'Shipment information received'],
    ], '运输途中', 'BE');
    expect(result.events?.map((event) => [event.description, event.stage, event.stage_source ?? null])).toEqual([
      ['Yanwen facility - Outbound', 'in_transit', null],
      ['Yanwen Pickup Scan', 'accepted', null],
      ['Arrival at international depot', 'registered', 'none'],
      ['Arrival at facilities', 'registered', 'none'],
      // The shared rules read the announcement itself.
      ['Item is announced / Landmark Global (bpost) received the information', undefined, null],
      ['Shipment information received', 'registered', null],
    ]);
    // The same rows after the pickup are the parcel arriving.
    const arrived = history([
      ['2026-11-04', '04:55:00 [GMT+01]', 'BE', 'Arrival at international depot'],
      ['2026-11-04', '04:55:00 [GMT+01]', 'BE', 'Item is announced / Landmark Global (bpost) received the information'],
      ['2026-10-30', '19:20:44 [GMT+08]', '', 'Yanwen Pickup Scan'],
    ], '运输途中', 'BE');
    expect(arrived.events?.[0]).not.toHaveProperty('stage_source');
    expect(arrived.events?.[0]?.location).toBeTruthy();
  });

  it("keeps InPost's records of the sender's data and the recipient's choice on the stage before them, its pickup from Yanwen in transit, and its code and name as no place", () => {
    const result = history([
      ['2026-03-05', '04:28:00 [GMT+08]', '', 'Despatched and en route to Inpost'],
      ['2026-03-04', '05:04:24 [GMT+08]', '', 'Arrived at domestic terminal station'],
      ['2026-03-04', '04:57:00 [GMT+08]', '', 'Yanwen facility - Outbound'],
      ['2026-03-03', '19:53:00 [GMT+00]', 'INPOST', 'Parcel Picked Up'],
      ['2026-03-03', '19:06:44 [GMT+00]', 'INPOST', 'Preference applied'],
      ['2026-03-04', '00:54:57 [GMT+08]', '03', 'Pre-shipment Info sent to carrier'],
      ['2026-03-03', '20:48:56 [GMT+08]', '', 'Processing information input'],
      ['2026-03-03', '20:48:38 [GMT+08]', '', 'Yanwen Pickup Scan'],
      ['2026-03-02', '03:31:57 [GMT+08]', '', 'Shipment information received'],
    ], '运输途中', 'GB');
    expect(result.events?.[0]).toMatchObject({ description: 'Despatched and en route to Inpost', stage: 'in_transit' });
    expect(result.events?.slice(3, 6).map((event) => [event.description, event.stage, event.stage_source, event.location])).toEqual([
      ['Parcel Picked Up', 'in_transit', undefined, ''],
      ['Preference applied', 'accepted', 'none', ''],
      ['Pre-shipment Info sent to carrier', 'accepted', 'none', ''],
    ]);
    for (const wording of ['Preference applied', 'Pre-shipment Info sent to carrier']) {
      expect(statusMap.stage(null, normalizeStatusWording(wording)), wording).toBeUndefined();
      expect(statusMap.gaps?.map((gap) => gap.wording), wording).toContain(normalizeStatusWording(wording));
    }
    for (const wording of ['Parcel Picked Up', 'Despatched and en route to Inpost']) expect(statusMap.stage(null, normalizeStatusWording(wording)), wording).toBe('in_transit');
    // A scan stored with the code or the name as its place, and the stage it had then, is the same scan.
    const incoming = { stage: 'accepted', description: 'Pre-shipment Info sent to carrier', location: '', providerCode: '' };
    expect(sameInstantIdentityPolicy.matches?.(incoming, { ...incoming, location: '03', stage: 'in_transit' })).toBe(true);
    expect(sameInstantIdentityPolicy.matches?.(incoming, { ...incoming, location: 'INPOST', stage: 'in_transit' })).toBe(true);
    expect(sameInstantIdentityPolicy.matches?.(incoming, { ...incoming, location: 'Example Town', stage: 'in_transit' })).toBe(false);
    expect(sameInstantIdentityPolicy.matches?.(incoming, { ...incoming, location: '03', description: 'Preference applied' })).toBe(false);
  });

  it("keeps a delivering post's records of the item's data and of its new delivery estimate on the stage before them, without their places", () => {
    const result = history([
      ['2026-03-05', '04:28:00 [GMT+08]', '', 'Port of departure - Departure'],
      ['2026-03-04', '21:21:00 [GMT+08]', 'EXAMPLE TOWN', 'EXPECTED DELIVERY DATE UPDATED'],
      ['2026-03-04', '12:33:04 [GMT+08]', 'In Transit', 'Initial item information received'],
      ['2026-03-04', '08:18:45 [GMT+08]', '', 'Arrived at domestic terminal station'],
      ['2026-03-03', '15:09:00 [GMT+08]', '', 'Yanwen Pickup Scan'],
    ], '运输途中', 'CR');
    expect(result.events?.[1]).toMatchObject({ description: 'EXPECTED DELIVERY DATE UPDATED', stage: 'in_transit', stage_source: 'none', location: '' });
    expect(result.events?.[2]).toMatchObject({ description: 'Initial item information received', stage: 'in_transit', stage_source: 'none', location: '' });
    for (const wording of ['Initial item information received', 'EXPECTED DELIVERY DATE UPDATED', 'DELIVERY MAY BE DELAYED DUE TO TRANSPORTATION DELAY']) {
      expect(yanwenStatus(wording), wording).toBeUndefined();
      expect(statusMap.stage(null, normalizeStatusWording(wording)), wording).toBeUndefined();
      expect(statusMap.gaps?.map((gap) => gap.wording), wording).toContain(normalizeStatusWording(wording));
    }
  });

  it("reads Emile's scans as Emile's own map does, its remark after a full stop, and not that remark as the place", () => {
    const result = history([
      ['2026-03-06', '09:10:00 [GMT-05]', '', 'DELIVERY MAY BE DELAYED DUE'],
      ['2026-03-05', '18:02:11 [GMT-05]', 'ADDRESS AND POSTAL CODE DO NOT MATCH', 'DELIVERY EXCEPTION.ADDRESS AND POSTAL CODE DO NOT MATCH'],
      ['2026-03-05', '17:40:00 [GMT-05]', '', 'DELIVERY EXCEPTION, WAIT FOR INFORMATION CONFIRMATION'],
      ['2026-03-05', '06:20:30 [GMT-05]', 'EXAMPLE TOWN', 'ARRIVE AT THE WAREHOUSE'],
      ['2026-03-02', '03:31:57 [GMT+08]', '', 'Shipment information received'],
    ], '运输途中', 'CA');
    expect(result.events?.slice(0, 4).map(({ location, stage }) => [location, stage])).toEqual([
      ['', 'in_transit'], ['', 'exception'], ['', 'exception'], ['EXAMPLE TOWN', 'in_transit'],
    ]);
    for (const [wording, emile] of [['DELIVERY EXCEPTION.BUSINESS CLOSED', 'DELIVERY EXCEPTION (BUSINESS CLOSED)'],
      ['DELIVERY EXCEPTION', 'DELIVERY EXCEPTION'], ['DELIVERY MAY BE DELAYED DUE.PROCESSING', 'DELIVERY MAY BE DELAYED DUE (PROCESSING)']] as const) {
      const stage = statusMapAnswer({ carrier: 'emile', description: emile });
      expect(stage, emile).toMatchObject({ kind: 'mapped' });
      expect(statusMapAnswer({ carrier: 'yanwen', description: wording }), wording).toEqual(stage);
    }
  });

  it("keeps a partner's record of the order's data, after Yanwen's pickup or in its minute before it, on the stage before it", () => {
    const after = history([
      ['2026-03-04', '14:23:48 [GMT+08]', '', 'Processing information input'],
      ['2026-03-04', '11:24:00 [GMT+08]', '', 'Order information received'],
      ['2026-03-04', '07:28:00 [GMT+08]', '', 'Yanwen Pickup Scan'],
      ['2026-03-02', '03:31:57 [GMT+08]', '', 'Shipment information received'],
    ], '运输途中', 'GB');
    expect(after.events?.[1]).toMatchObject({ description: 'Order information received', stage: 'accepted', stage_source: 'none' });
    const before = history([
      ['2026-03-04', '07:28:21 [GMT+08]', '', 'Yanwen Pickup Scan'],
      ['2026-03-04', '07:28:00 [GMT+08]', '', 'Order information received'],
      ['2026-03-02', '03:31:57 [GMT+08]', '', 'Shipment information received'],
    ], '运输途中', 'GB');
    expect(before.events?.[1]).toMatchObject({ description: 'Order information received', stage: 'registered', stage_source: 'none' });
    expect(before).toMatchObject({ current_stage: 'accepted' });
    expect(yanwenStatus('Order information received')).toBeUndefined();
    expect(statusMap.stage(null, normalizeStatusWording('Order information received'))).toBeUndefined();
    expect(statusMap.gaps?.map((gap) => gap.wording)).toContain(normalizeStatusWording('Order information received'));
  });

  it("keeps the partners' other records of the order, relayed while Yanwen still has the parcel, on its pickup's stage", () => {
    for (const wording of ['Sender has despatched item', "Order information received. We're expecting your parcel to arrive with us.", 'Order Submited.', 'Waybill Generated',
      'Shipping information received. Your parcel is on its way to UniUni for delivery to you', 'Order details received', 'Parcel data received', 'Received data',
      'Order received. Shipping Label Created.', 'Forecast has been received', 'shipment data generated in NB system']) {
      const result = history([
        ['2026-03-04', '18:05:00 [GMT+08]', '', wording],
        ['2026-03-04', '14:23:48 [GMT+08]', '', 'Processing information input'],
        ['2026-03-04', '07:28:00 [GMT+08]', '', 'Yanwen Pickup Scan'],
      ], '运输途中', 'GB');
      expect(result.events?.[0], wording).toMatchObject({ description: wording, stage: 'accepted', stage_source: 'none' });
      expect(result, wording).toMatchObject({ status: 'in_transit', current_stage: 'accepted' });
      // Before the pickup, it is the order a label opens.
      expect(history([['2026-03-03', '22:24:03 [GMT+08]', '', wording]], '制单完成', 'GB'), wording)
        .toMatchObject({ status: 'pending', current_stage: 'registered', events: [{ stage: 'registered', stage_source: 'none' }] });
      expect(statusMap.stage(null, normalizeStatusWording(wording)), wording).toBeUndefined();
      expect(statusMap.gaps?.map((gap) => gap.wording), wording).toContain(normalizeStatusWording(wording));
    }
  });

  it("keeps a partner's order, written after Yanwen's pickup, on the pickup's stage without the order's place", () => {
    const result = history([
      ['2026-03-04', '08:18:45 [GMT+08]', '', 'Arrived at domestic terminal station'],
      ['2026-03-03', '22:24:03 [GMT+08]', 'Exampletown, ZZ, US', 'Shipping Order Created.'],
      ['2026-03-03', '15:09:00 [GMT+08]', '', 'Yanwen Pickup Scan'],
    ], '运输途中', 'US');
    expect(result.events?.[1]).toMatchObject({ description: 'Shipping Order Created.', stage: 'accepted', stage_source: 'none', location: '' });
    // Alone, it is the order a label opens.
    const alone = history([['2026-03-03', '22:24:03 [GMT+08]', '', 'Shipping Order Created.']], '运输途中', 'US');
    expect(alone.events?.[0]).toMatchObject({ stage: 'registered', stage_source: 'none' });
  });

  it("stages the delivering carrier's loading in Canada on the scan itself, as the category files it", () => {
    const result = history([
      ['2026-03-10', '07:43:04 [GMT-04]', 'EXAMPLE TOWN, ZZ', 'Loaded on Truck'],
      ['2026-03-10', '03:37:32 [GMT-04]', 'EXAMPLE TOWN, ZZ', 'Arrived at Terminal Location'],
      ['2026-03-09', '21:14:42 [GMT-04]', 'EXAMPLE CITY, ZZ', 'Received from Prior Carrier'],
      ['2026-03-09', '12:45:00 [GMT-04]', '', 'Scanned arrived at FB Canada'],
    ], '正在派送', 'CA');
    expect(result.events?.map((event) => event.stage)).toEqual(['out_for_delivery', 'in_transit', 'in_transit', 'in_transit']);
    expect(result).toMatchObject({ status: 'out_for_delivery', current_stage: 'out_for_delivery', last_update: '2026-03-10T07:43:04-04:00' });
  });

  it("reads a Turkish leg's postal events through customs to the collection point's hold, whatever country they name", () => {
    for (const [wording, stage] of [
      ['Shipment sent from destination transit centre,Despatched to overseas (Country code: TR)', 'in_transit'],
      ['Shipment received at Post Office,Arrival at Destination Post (Country: TR)', 'in_transit'],
      ['Shipment arrived at overseas hub/ branch,Arrival at Processing Center (Country code: GR)', 'in_transit'],
      ['IN TRANSIT,Present to Import Customs', 'customs'],
      ['Shipment released from customs/ government check point,Released from Custom', 'in_transit'],
      ['Shipment hold for collection,Receive item at collection point for pick-up (Country: TR)', 'ready_for_pickup'],
    ] as const) {
      expect(yanwenStatus(wording)?.stage, wording).toBe(stage);
      expect(statusMap.stage(null, normalizeStatusWording(wording)), wording).toBe(stage);
    }
    const result = history([
      ['2026-03-12', '13:53:00 [GMT+03]', '', 'Shipment hold for collection,Receive item at collection point for pick-up (Country: TR)'],
      ['2026-03-12', '13:53:00 [GMT+03]', '', 'Shipment released from customs/ government check point,Released from Custom'],
      ['2026-03-12', '11:40:00 [GMT+03]', '', 'IN TRANSIT,Present to Import Customs'],
    ], '运输途中', 'TR');
    expect(result.events?.map((event) => event.stage)).toEqual(['ready_for_pickup', 'in_transit', 'customs']);
    expect(result).toMatchObject({ status: 'out_for_delivery', current_stage: 'ready_for_pickup' });
  });

  it("reads J&T Australia's relayed scans as J&T's map does, its pickup after Yanwen's batch handover as transit", () => {
    for (const [wording, stage] of [
      ['The parcel has been successfully picked up and is being prepared for transportation. Customer service:130000', 'in_transit'],
      ['The parcel is dispatched from the transit center to the next destination', 'in_transit'],
      ['The parcel arrives at the distribution center and is prepared for transport to the next destination.', 'in_transit'],
      ['Your parcel is out for delivery. If you have any questions, please call customer service:130000, Thank you for your patience.', 'out_for_delivery'],
    ] as const) {
      expect(yanwenStatus(wording)?.stage, wording).toBe(stage);
      expect(statusMap.stage(null, normalizeStatusWording(wording)), wording).toBe(stage);
    }
    const result = history([
      ['2026-10-27', '17:02:19 [GMT+08]', 'EXAMPLE DEPOT', 'Your parcel is out for delivery. If you have any questions, please call customer service:130000, Thank you for your patience.'],
      ['2026-10-27', '15:55:37 [GMT+08]', 'EXAMPLE HUB', 'The parcel has been successfully picked up and is being prepared for transportation. Customer service:130000'],
      ['2026-10-26', '17:07:06 [GMT+10]', '', 'Batch delivery to carrier', 'LH40'],
    ], '正在派送', 'AU');
    expect(result.events?.map((event) => event.stage)).toEqual(['out_for_delivery', 'in_transit', 'in_transit']);
    expect(result).toMatchObject({ status: 'out_for_delivery', current_stage: 'out_for_delivery' });
    // Without J&T's customer service line and the courtesy that offers it, as J&T's own adapter.
    expect(result.events?.slice(0, 2).map((event) => event.description)).toEqual([
      'Your parcel is out for delivery.', 'The parcel has been successfully picked up and is being prepared for transportation.']);
    expect(JSON.stringify(result)).not.toMatch(/130000|customer service/i);
    for (const event of result.events!.slice(0, 2)) expect(statusMap.stage(null, normalizeStatusWording(event.description!)), event.description).toBe(event.stage);
    // Another courier's pickup sentence is not J&T's.
    expect(yanwenStatus('The parcel has been successfully picked up. Customer service:130000')).toBeUndefined();
  });

  it("reads YWE's relayed scans as YWE's map does, its hub's receipt after Yanwen's batch handover as transit", () => {
    for (const [wording, stage] of [
      ['Parcel received by ORD01.', 'in_transit'],
      ['Parcel received by in LAX01.', 'in_transit'],
      ['Container received', 'in_transit'],
      ['Parcel received by local Facility.', 'in_transit'],
      ['Parcel is out for delivery.', 'out_for_delivery'],
      ['Parcel has been delivered.(Front door)', 'delivered'],
    ] as const) {
      expect(yanwenStatus(wording)?.stage, wording).toBe(stage);
      expect(statusMap.stage(null, normalizeStatusWording(wording)), wording).toBe(stage);
    }
    const result = history([
      ['2026-11-08', '07:55:07 [GMT-06]', 'EXAMPLE CITY, IL, US', 'Parcel is out for delivery.'],
      ['2026-11-07', '17:00:01 [GMT-06]', 'EXAMPLE CITY, IL, US', 'Parcel received by local Facility.'],
      ['2026-11-07', '16:59:56 [GMT-06]', 'EXAMPLE CITY, IL, US', 'Parcel received by ORD01.'],
      ['2026-11-07', '15:37:00 [GMT-06]', '', 'Batch delivery to carrier', 'LH40'],
    ], '正在派送', 'US');
    expect(result.events?.map((event) => event.stage)).toEqual(['out_for_delivery', 'in_transit', 'in_transit', 'in_transit']);
    expect(result).toMatchObject({ status: 'out_for_delivery', current_stage: 'out_for_delivery' });
  });

  it('reads a parcel its last mile could not hand over: the missed rounds, the next one, and the way back when none is left', () => {
    const before: Row[] = [
      ['2026-11-08', '16:20:41 [GMT-06]', 'EXAMPLE CITY, IL, US', 'Parcel delivery abnormal [No Access]. Parcel will be returned to the warehouse.'],
      ['2026-11-08', '07:55:07 [GMT-06]', 'EXAMPLE CITY, IL, US', 'Parcel is out for delivery.'],
      ['2026-11-07', '15:37:00 [GMT-06]', '', 'Batch delivery to carrier', 'LH40'],
      ['2026-11-06', '09:14:00 [GMT-06]', 'ORD', 'Customs clearance completed'],
      ['2026-11-01', '19:02:33 [GMT+08]', 'Example facility', 'Yanwen Pickup scan', 'PU10'],
    ];
    const missed = history(before, undefined, 'US');
    expect(missed).toMatchObject({ status: 'exception', current_stage: 'failed_attempt', last_update: '2026-11-08T16:20:41-06:00', destination_country: 'US' });
    expect(missed.events?.map((event) => event.stage)).toEqual(['failed_attempt', 'out_for_delivery', 'in_transit', 'in_transit', 'accepted']);
    const again = history([['2026-11-09', '08:11:30 [GMT-06]', 'EXAMPLE CITY, IL, US', 'Parcel is out for delivery.'], ...before], undefined, 'US');
    expect(again).toMatchObject({ status: 'out_for_delivery', current_stage: 'out_for_delivery' });
    const back = history([['2026-12-02', '11:05:00 [GMT+08]', 'Example facility', 'Package return, Received by shipper'], ...before], undefined, 'US');
    expect(back).toMatchObject({ status: 'exception', current_stage: 'returned', last_status_text: 'Package return, Received by shipper' });
    expect(back).not.toHaveProperty('delivered_at');
  });

  it("reads UPS's scans at the hub of the batch handover on the handover's clock, whatever offset they state", () => {
    const rows: Row[] = [
      ['2026-12-24', '09:26:00 [GMT-05]', '', 'Departed UPS Facility'],
      ['2026-12-23', '21:37:00 [GMT-05]', '', 'Arrived at UPS Facility'],
      ['2026-12-22', '05:19:00 [GMT-05]', '', 'Departed UPS Facility'],
      ['2026-12-21', '15:24:00 [GMT-05]', '', 'Package processed'],
      ['2026-12-21', '12:52:00 [GMT-08]', '', 'Batch delivery to carrier', 'LH40'],
    ];
    expect(history(rows, '运输途中', 'US').events?.map((event) => event.time)).toEqual([
      // After the first departure no row says where the parcel is.
      '2026-12-24T09:26:00-05:00', '2026-12-23T21:37:00-05:00',
      '2026-12-22T05:19:00-08:00', '2026-12-21T15:24:00-08:00', '2026-12-21T12:52:00-08:00']);
    // Before the departure is scanned, the take-over is read the same way.
    expect(history(rows.slice(3), '运输途中', 'US').events?.map((event) => event.time)).toEqual(['2026-12-21T15:24:00-08:00', '2026-12-21T12:52:00-08:00']);
  });

  it('reads a line that writes each scan with its group or its result, its data and its catch-all row as the intake', () => {
    const rows: Row[] = [
      ['2026-03-20', '10:00:00 [GMT-05]', '', 'International express_Clearance is completed'],
      ['2026-03-20', '06:00:00 [GMT-05]', '', 'International express_Shipment Customs Update'],
      ['2026-03-18', '21:00:00 [GMT-05]', '', 'Flight arrival_SUCCESS', 'LH30'],
      ['2026-03-18', '11:00:00 [GMT+01]', '', 'Flight departure_SUCCESS', 'LH20'],
      ['2026-03-13', '18:00:00 [GMT+08]', '', 'International express_Released by export customs'],
      ['2026-03-13', '16:00:00 [GMT+08]', '', 'International express_Domestic customs clearance began'],
      ['2026-03-12', '15:20:00 [GMT+08]', '', 'Outbound from the port center/transfer center_SUCCESS'],
      ['2026-03-11', '15:10:00 [GMT+08]', '', 'Inbound in the port center/transfer center_SUCCESS'],
      ['2026-03-10', '20:30:09 [GMT+08]', '', 'Hand over documents_Electronic data received'],
      ['2026-03-10', '20:30:06 [GMT+08]', '', 'International express_Other status of international express mail'],
      ['2026-03-10', '20:30:01 [GMT+08]', 'Example facility', 'Yanwen Pickup scan', 'PU10'],
    ];
    const result = history(rows, '运输途中', 'CO');
    expect(result.events?.map((event) => event.stage)).toEqual(['in_transit', 'customs', 'in_transit', 'in_transit', 'in_transit', 'customs',
      'in_transit', 'in_transit', 'accepted', 'accepted', 'accepted']);
    expect(history(rows.slice(1), '运输途中', 'CO')).toMatchObject({ current_stage: 'customs' });
    expect(statusMapAnswer({ carrier: 'yanwen', providerCode: null, description: 'International express_Other status of international express mail' }))
      .toMatchObject({ kind: 'intentional_gap' });
  });

  it("keeps the day alone of the arrival at Australia's cargo terminal, which comes at midnight", () => {
    const events = history([
      ['2026-12-17', '00:00:00 [GMT+11]', '', 'Vehicle Arrives at the cargo terminal'],
      ['2026-12-16', '11:38:00 [GMT+11]', '', 'Vehicle Arrives at the cargo terminal'],
    ], '运输途中', 'AU').events;
    expect(events?.map((event) => event.time ?? event.local_time)).toEqual(['2026-12-17', '2026-12-16T11:38:00+11:00']);
  });

  it("reads DHL eCommerce's intake after Yanwen's batch handover in the United States as transit", () => {
    for (const wording of ['PACKAGE RECEIVED AT DHL ECOMMERCE DISTRIBUTION CENTER', 'DEPARTURE ORIGIN DHL ECOMMERCE FACILITY']) {
      expect(yanwenStatus(wording), wording).toEqual({ status: 'in_transit', stage: 'in_transit' });
      expect(statusMap.stage(null, normalizeStatusWording(wording)), wording).toBe('in_transit');
    }
    const result = history([
      ['2026-11-08', '01:21:18 [GMT-05]', 'EXAMPLE CITY, NJ, US', 'DEPARTURE ORIGIN DHL ECOMMERCE FACILITY'],
      ['2026-11-07', '13:51:47 [GMT-05]', 'EXAMPLE CITY, NJ, US', 'PACKAGE RECEIVED AT DHL ECOMMERCE DISTRIBUTION CENTER'],
      ['2026-11-07', '09:56:00 [GMT-05]', '', 'Batch delivery to carrier', 'LH40'],
    ], '运输途中', 'US');
    expect(result.events?.map((event) => event.stage)).toEqual(['in_transit', 'in_transit', 'in_transit']);
    expect(result).toMatchObject({ status: 'in_transit', current_stage: 'in_transit' });
  });

  it("reads Morning Global's and MailAmericas' relayed scans as their maps do, Morning Global's hand-over after customs as transit", () => {
    for (const [wording, stage] of [
      ['Handed Over for Delivery', 'in_transit'],
      ['Customs Cleared', 'in_transit'],
      ['Customs Clearance Begins', 'customs'],
      ['Arrive Destination', 'in_transit'],
      ['Flight Departure to Destination', 'in_transit'],
      ['Collection', 'in_transit'],
      ['Undelivered and Exceptions - Under return process at destination', 'exception'],
      ['Received by Destination Customs', 'customs'],
      ['Released', 'in_transit'],
      ['Hand over to Last Mile Provider', 'in_transit'],
      ['Received at Branch', 'in_transit'],
      ['In distribution with postman', 'out_for_delivery'],
      ['Returned for failed delivery', 'exception'],
    ] as const) {
      expect(yanwenStatus(wording)?.stage, wording).toBe(stage);
      expect(statusMap.stage(null, normalizeStatusWording(wording)), wording).toBe(stage);
    }
    const result = history([
      ['2026-11-08', '08:06:19 [GMT+00]', '', 'Handed Over for Delivery'],
      ['2026-11-08', '07:59:46 [GMT+00]', '', 'Customs Cleared'],
      ['2026-11-08', '07:55:25 [GMT+00]', '', 'Customs Clearance Begins'],
      ['2026-11-06', '18:27:00 [GMT+00]', '', 'Arrive Destination', 'LH30'],
      ['2026-11-01', '19:42:10 [GMT+08]', '', 'Collection'],
    ], undefined, 'US');
    expect(result.events?.map((event) => event.stage)).toEqual(['in_transit', 'in_transit', 'customs', 'in_transit', 'in_transit']);
    expect(result).toMatchObject({ status: 'in_transit', current_stage: 'in_transit' });
  });

  it("reads iMile's relayed scans in Germany as iMile's map does", () => {
    for (const [wording, stage] of [
      ['【Example DC】Parcel shipped to【Example DS】.', 'in_transit'],
      ['【Example DS】Dispatch task assigned to DA.', 'in_transit'],
    ] as const) {
      expect(yanwenStatus(wording)?.stage, wording).toBe(stage);
      expect(statusMap.stage(null, normalizeStatusWording(wording)), wording).toBe(stage);
    }
    // Without iMile's centre in 【】, the sentence is no relay of iMile's.
    expect(yanwenStatus('Dispatch task assigned to DA.')).toBeUndefined();
  });

  it("reads Colis Privé's relayed scans as Colis Privé's map does, its take-over after Yanwen's batch handover as transit", () => {
    for (const [wording, stage] of [
      ['Votre colis est pris en charge par Colis Privé. Il va être expédié vers notre agence régionale de distribution', 'in_transit'],
      ['Votre colis est arrivé sur notre agence régionale de distribution.', 'in_transit'],
      ['Colis reçu par le distributeur', 'in_transit'],
      ['Votre colis est en cours de distribution par le livreur', 'out_for_delivery'],
      ['Nous avons tenté de livrer votre colis.', 'failed_attempt'],
      ['Votre colis va être prochainement déposé en Point Relais.', 'in_transit'],
      ['Colis déposé en relais', 'ready_for_pickup'],
    ] as const) {
      expect(yanwenStatus(wording)?.stage, wording).toBe(stage);
      expect(statusMap.stage(null, normalizeStatusWording(wording)), wording).toBe(stage);
    }
    // La Poste's own sentences keep the reading of La Poste's codes, and a sentence of neither opening is no relay.
    expect(yanwenStatus('Votre colis est sur son site de distribution. Nous le préparons pour le mettre en livraison.')?.stage).toBe('out_for_delivery');
    expect(yanwenStatus("l'adresse de livraison est incomplète et nous ne pouvons pas vous livrer votre colis. Nous sommes à la recherche d'informations complémentaires nous permettant d'assurer la bonne livraison de votre colis. Vous pouvez contacter notre service clients pour apporter les compléments nécessaires.")?.stage).toBe('exception');
    expect(yanwenStatus('Le colis est pris en charge')).toBeUndefined();
    // The driver's receipt comes with its accents misread; the wording is read back. The newest scan, on its way to
    // a relay point, gives the status where the category already files the parcel as waiting for pickup.
    const result = history([
      ['2026-12-08', '16:13:00 [GMT+01]', '', 'Votre colis va être prochainement déposé en Point Relais.'],
      ['2026-12-08', '15:17:00 [GMT+01]', '', 'Nous avons tenté de livrer votre colis.'],
      ['2026-12-08', '12:13:00 [GMT+01]', '', 'Votre colis est en cours de distribution par le livreur'],
      ['2026-12-08', '11:52:00 [GMT+01]', '', 'Colis re\u00c3\u00a7u par le distributeur'],
      ['2026-12-07', '19:49:00 [GMT+01]', '', 'Batch delivery to carrier', 'LH40'],
    ], '到达待取', 'LU');
    expect(result.events?.map((event) => [event.description, event.stage])).toEqual([
      ['Votre colis va être prochainement déposé en Point Relais.', 'in_transit'],
      ['Nous avons tenté de livrer votre colis.', 'failed_attempt'],
      ['Votre colis est en cours de distribution par le livreur', 'out_for_delivery'],
      ['Colis reçu par le distributeur', 'in_transit'],
      ['Batch delivery to carrier', 'in_transit'],
    ]);
    expect(result).toMatchObject({ status: 'in_transit', current_stage: 'in_transit' });
  });

  it("reads the hand-over on the truck as the batch delivery, and GAASH's way to the pickup point in transit whatever the category says", () => {
    const result = history([
      ['2026-07-03', '10:00:00 [GMT+03]', 'EXAMPLE DEPOT', 'On the way to pickup location'],
      ['2026-07-02', '15:00:00 [GMT+03]', 'EXAMPLE DEPOT', 'Entered w/h - assigned to pickup point'],
      ['2026-07-01', '09:00:00 [GMT+02]', '', 'Handover on the truck', 'LH40'],
    ], '正在派送');
    expect(result.events?.map((event) => [event.description, event.stage])).toEqual([
      ['On the way to pickup location', 'in_transit'],
      ['Entered w/h - assigned to pickup point', 'in_transit'],
      ['Handover on the truck', 'in_transit'],
    ]);
    expect(result).toMatchObject({ status: 'in_transit', current_stage: 'in_transit' });
    for (const wording of ['Handover on the truck', 'On the way to pickup location']) {
      expect(statusMap.stage(null, normalizeStatusWording(wording)), wording).toBe('in_transit');
    }
  });

  it("reads a destination courier's hub, task, sorting and outbound scan, PDN Express's receipt and Poste Italiane's first scan, after the import release as transit", () => {
    for (const wording of ['ARRIVE TRANSITHUB', 'TASK ASSIGNED', 'ORDER SORTED', 'OUTBOUND SCANNED', "We've got your package.", 'First parcel scan along Poste Italiane’s logistic network']) {
      expect(yanwenStatus(wording), wording).toEqual({ status: 'in_transit', stage: 'in_transit' });
      expect(statusMap.stage(null, normalizeStatusWording(wording)), wording).toBe('in_transit');
    }
  });

  it("reads a partner's number allocated seconds after Yanwen's data entry as the intake, and UniUni's sorting hub as transit", () => {
    for (const [wording, stage] of [['Tracking number allocated & order ready', 'accepted'], ['Parcel received at UniUni Sorting Hub.', 'in_transit']] as const) {
      expect(yanwenStatus(wording), wording).toEqual({ status: 'in_transit', stage });
      expect(statusMap.stage(null, normalizeStatusWording(wording)), wording).toBe(stage);
    }
  });

  it('reads arrival at the post office as transit', () => {
    const wording = 'Arrived at Post Office';
    const result = history([['2026-10-27', '17:02:19 [GMT+08]', 'EXAMPLE DEPOT', wording]]);
    expect(result.events![0]).toMatchObject({ description: wording, stage: 'in_transit' });
    expect(statusMap.stage(null, normalizeStatusWording(wording))).toBe('in_transit');
  });

  it("reads a Czech last mile's dispatch between its depots and its arrival at the delivering depot as transit", () => {
    for (const wording of ['Packet has been prepared to be dispatched from depo - Example, Street 1 to depo, Example - Town, Street 2/3.',
      'Your parcel has arrived at the depot Example, Street 4. We’re now preparing it for delivery.',
      'Packet has been prepared to be dispatched from depo, Example - Town, Street 5/6 to Z-BOX Example Town 7, Street, Example 8/9.']) {
      expect(statusMap.stage(null, normalizeStatusWording(wording)), wording).toBe('in_transit');
    }
  });

  it("reads the parcel at Packeta's branch and Omniva's notice of the parcel in its machine as ready to collect", () => {
    for (const description of ['Packet has arrived at the final destination.', 'A notification of shipment arrival has been sent']) {
      expect(statusMapAnswer({ carrier: 'yanwen', providerCode: null, description }), description).toEqual({ kind: 'mapped', stage: 'ready_for_pickup' });
    }
  });

  it("reads GAASH's arrival at a pickup point, relayed with the point's address and hours, as ready to collect", () => {
    const wording = 'Arrived at pickup location->Name:Sample Shop,CityName:Sample Town,StreetName:Sample Street 1,HouseNumber:,'
      + 'ZipCode:0000000,OpeningHours:Mon,Tue: 09:00-13:00, 16:00-19:00';
    expect(statusMapAnswer({ carrier: 'yanwen', providerCode: null, description: wording })).toEqual({ kind: 'mapped', stage: 'ready_for_pickup' });
    expect(yanwenStatus(wording)).toEqual({ status: 'out_for_delivery', stage: 'ready_for_pickup' });
    // The local courier's receipt without a stop and its delivery station before the round are on the way.
    for (const description of ['Received', 'Arriving at the delivery station']) {
      expect(statusMapAnswer({ carrier: 'yanwen', providerCode: null, description }), description).toEqual({ kind: 'mapped', stage: 'in_transit' });
    }
  });

  it("names the point a parcel waits at from the last mile's scan, when the scan gives its address and not a town", () => {
    const at = (place: string, wording = 'Shipment is ready for collection from the parcel machine', ...before: Parameters<typeof history>[0]) =>
      normalizeCarrierResult(history([...before, ['2026-07-03', '10:00:00 [GMT+03]', place, wording]]));
    expect(at('SAMPLE MARKET Sample Street 44')).toMatchObject({ pickup_point: 'SAMPLE MARKET Sample Street 44' });
    expect(at('Sample Street, 1, Sample Town').pickup_point).toBe('Sample Street, 1, Sample Town');
    for (const town of ['SAMPLE TOWN, AZ 00000', '0000-SAMPLE, Cyprus', 'Spain', '']) expect(at(town), town).not.toHaveProperty('pickup_point');
    // Collected there, and brought to the door after all.
    const delivered: Parameters<typeof history>[0][number] = ['2026-07-05', '10:00:00 [GMT+03]', '', 'Delivered'];
    expect(at('Sample Street 44', undefined, delivered)).toMatchObject({ current_stage: 'delivered', pickup_point: 'Sample Street 44' });
    expect(at('Sample Street 44', undefined, delivered, ['2026-07-04', '10:00:00 [GMT+03]', '', 'Out for delivery'])).not.toHaveProperty('pickup_point');
    expect(at('Sample Street 44', undefined, delivered, ['2026-07-04', '10:00:00 [GMT+03]', '', 'Arrived at Post Office'])).not.toHaveProperty('pickup_point');
    // GAASH names the point in the scan's own words.
    expect(at('TLV', 'Arrived at pickup location->Name:Sample Shop,CityName:Sample Town,StreetName:Sample Street 1,HouseNumber:,ZipCode:0000000,OpeningHours:Mon,Tue: 09:00-13:00').pickup_point)
      .toBe('Sample Shop\nSample Street 1\n0000000 Sample Town');
  });

  it('reads a listed sentence with its closing full stop or without it', () => {
    expect(yanwenStatus('ITEM HAS BEEN PRESENTED TO CANADA BORDER SERVICES AGENCY FOR CUSTOMS REVIEW.')?.stage).toBe('customs');
    expect(yanwenStatus('Item has been presented to Canada Border Services Agency for customs review')?.stage).toBe('customs');
    // Matkahuolto's van leaves the parcel at the pickup point: the point calls the recipient, who collects it later.
    for (const [description, stage] of [['Loaded for delivery to parcel point', 'out_for_delivery'], ['Delivered to parcel point', 'in_transit'],
      ['Received at parcel point', 'ready_for_pickup'], ['Shipment Delayed,Incorrect Address', 'exception']] as const) {
      expect(statusMapAnswer({ carrier: 'yanwen', providerCode: null, description }), description).toEqual({ kind: 'mapped', stage });
    }
    // Canada's customs letting the parcel go after their examination, and Canada Post's new label on it.
    for (const description of ['POST CUSTOMS EXAMINATION - GOODS RELEASED', 'LABEL CORRECTION APPLIED', 'Shipment arrived to sorting hub']) {
      expect(statusMapAnswer({ carrier: 'yanwen', providerCode: null, description }), description).toEqual({ kind: 'mapped', stage: 'in_transit' });
    }
    for (const description of ['First arrival notification sent', 'Estimated Time of Departure2026-12-17 03:35:10']) {
      expect(statusMapAnswer({ carrier: 'yanwen', providerCode: null, description }), description).toMatchObject({ kind: 'intentional_gap' });
    }
    expect(statusMapAnswer({ carrier: 'yanwen', providerCode: null, description: 'item has been presented to canada border services agency for customs review.' }))
      .toEqual({ kind: 'mapped', stage: 'customs' });
  });

  it('files every recorded wording, code and category under its recorded stage', () => {
    for (const entry of statuses.entries) {
      if (entry.code === 'LM40') expect(yanwenStatus(entry.wording ?? '', entry.code)?.stage, entry.code).toBe(entry.stage);
      else if (entry.code) expect(yanwenCategory(entry.code)?.stage, entry.code).toBe(entry.stage);
      // A US hub's receipt names it by its code.
      else expect(yanwenStatus((entry.wording ?? '').replace(/(?<= received by )…/, 'ORD01'))?.stage, entry.wording).toBe(entry.stage);
    }
  });

  it('deduplicates identical scans and proves each declared capability', () => {
    const $ = load(fixture());
    $('.czhaodl dl').each((_, element) => { const dl = $(element); dl.append(dl.find('dd').last().clone()); });
    const result = parse($.html(), NUMBER);
    expect(result.events).toHaveLength(4);
    const partner = distributed('UUS0000000000000001', 'UniUni', 'https://www.uniuni.com/');
    const checks: Record<string, boolean> = { history: Boolean(result.events?.length), location: Boolean(result.events?.some((event) => event.location)),
      delivered_at: Boolean(result.delivered_at), delivery_partner: Boolean(partner.delivery_carrier),
      delivery_tracking_number: Boolean(partner.delivery_tracking_number), destination_country: Boolean(result.destination_country),
      delivery_note: Boolean(parse(reworded('Delivered, Front Door/Porch', true).html(), NUMBER).delivery_note) };
    const metadata = JSON.parse(readFileSync(new URL('./carrier.json', import.meta.url), 'utf8'));
    for (const capability of metadata.capabilities) expect(checks[capability], capability).toBe(true);
  });
});

describe('Yanwen returns', () => {
  it('reads the scans after USPS sends the parcel back as its way back, and the delivery then as the return', () => {
    const rows: Row[] = [
      ['2026-12-12', '10:00:00 [GMT-05]', 'EXAMPLE TOWN', 'Delivered by', 'LM40'],
      ['2026-12-11', '09:00:00 [GMT-05]', 'EXAMPLE CENTRE', 'Arrived at USPS Destination Facility'],
      ['2026-12-10', '12:01:00 [GMT-05]', 'EXAMPLE CITY', 'Return to Sender Processed, No Mail Receptacle'],
      ['2026-12-10', '12:00:00 [GMT-05]', 'EXAMPLE CITY', 'Return to Sender'],
      ['2026-12-09', '08:00:00 [GMT-05]', 'EXAMPLE CITY', 'Out for Delivery'],
    ];
    const read = (scans: Row[]) => withReturnStates(history(scans, undefined, 'US'));
    const home = read(rows);
    expect(home).toMatchObject({ status: 'exception', current_stage: 'returned' });
    expect(home.delivered_at).toBeUndefined();
    expect(home.events!.map((event) => [event.stage, event.return_state])).toEqual([
      ['returned', undefined], ['exception', 'under_way'], ['exception', 'under_way'], ['exception', 'under_way'], ['out_for_delivery', undefined],
    ]);
    expect(read(rows.slice(1))).toMatchObject({ status: 'exception', current_stage: 'exception' });
  });
});

describe('Yanwen anonymous form retrieval', () => {
  it('uses the public browser signature with one fresh bounded form request', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(new Response(fixture()));
    const instance = adapter({ fetcher, trawl: null, browserExecutablePath: null, env: {}, recorder: NOOP_RECORDER });
    await expect(instance.track({ number: 'uk 000.000-005 yp' })).resolves.toMatchObject({ status: 'delivered' });
    const [url, init] = fetcher.mock.calls[0]!;
    expect(url).toBe('https://track.yw56.com.cn/en/querydel?nums=UK000000005YP&cyp=7cbe10bb0451c723ffac72e72cb79aa2');
    expect(yanwenTrackingUrl(NUMBER)).toBe(url);
    expect(init).toMatchObject({ method: 'POST', body: 'timeZone=1', cache: 'no-store', redirect: 'error' });
    expect(new Headers(init?.headers).has('Cookie')).toBe(false);
    expect(new Headers(init?.headers).has('Authorization')).toBe(false);
    expect(init?.signal).toBeInstanceOf(AbortSignal);
  });

  it('recognizes a Canadian last-mile number its page names, and leaves other answers open', async () => {
    const LAST_MILE = 'YW020406084';
    const $ = load(fixture());
    $('.ny_cxjg').append(`<input name="wcdhB${NUMBER}" type="hidden" value="${LAST_MILE}">`);
    $('.cx_top_nr').each((_, element) => { $(element).children('.colFlex').eq(1).html(`${LAST_MILE}<a></a>`); });
    const fetcher = vi.fn<typeof fetch>().mockResolvedValueOnce(new Response($.html()))
      .mockResolvedValueOnce(new Response(fixture('not-found').replaceAll(NUMBER, LAST_MILE)))
      .mockResolvedValueOnce(new Response(fixture()))
      .mockResolvedValueOnce(new Response('failure', { status: 403 }));
    const { recognize } = adapter({ fetcher, trawl: null, browserExecutablePath: null, env: {}, recorder: NOOP_RECORDER });
    await expect(recognize!(LAST_MILE)).resolves.toEqual({ known: true, finished: true, lastActivityAt: '2026-03-05T11:00:00.000Z' });
    await expect(recognize!(LAST_MILE)).resolves.toEqual({ known: false });
    await expect(recognize!(LAST_MILE)).rejects.toThrow('different or ambiguous');
    await expect(recognize!(LAST_MILE)).rejects.toMatchObject({ kind: 'challenge' });
    await expect(recognize!('tracking&nums')).resolves.toEqual({ known: false });
    expect(fetcher).toHaveBeenCalledTimes(4);
  });

  it('detects its Canadian last-mile numbers by their check digit, and asks its tracker about them alone', () => {
    expect(detectCarrierMatch('YW020406084')).toMatchObject({ carrier: 'unknown', confidence: 'low', candidates: ['yanwen', 'gls-it'] });
    expect(recognitionAskedCarriers('YW020406084')).toContain('yanwen');
    expect(detectCarrierMatch('YW020406085').candidates).toEqual(['gls-it']);
    expect(recognitionAskedCarriers('YW020406085')).not.toContain('yanwen');
  });

  it.each([[404, 'transport'], [410, 'transport'], [403, 'challenge'], [429, 'rate_limited']])('classifies HTTP %s without treating it as shipment absence', async (status, kind) => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(new Response('failure', { status: Number(status) }));
    await expect(new YanwenTracker({ fetcher }).fetch(NUMBER)).rejects.toMatchObject({ kind });
    expect(fetcher).toHaveBeenCalledTimes(1);
  });

  it('rejects unsupported inputs before I/O, propagates cancellation and limits response size', async () => {
    const unused = vi.fn<typeof fetch>();
    await expect(new YanwenTracker({ fetcher: unused }).fetch('tracking&nums')).rejects.toThrow(InvalidInputError);
    // The adapter refuses it before its lookup starts, so an ended signal does not hide it.
    await expect(adapter({ fetcher: unused, trawl: null, browserExecutablePath: null, env: {}, recorder: NOOP_RECORDER })
      .track({ number: 'tracking&nums' }, { signal: AbortSignal.abort() })).rejects.toMatchObject({ kind: 'invalid_input' });
    await expect(new YanwenTracker({ fetcher: unused }).fetch(NUMBER, { signal: AbortSignal.abort() })).rejects.toThrow();
    expect(unused).not.toHaveBeenCalled();
    const huge = vi.fn<typeof fetch>().mockResolvedValue(new Response('x'.repeat(1_000_001)));
    await expect(new YanwenTracker({ fetcher: huge }).fetch(NUMBER)).rejects.toThrow('unexpectedly large');
  });
});
