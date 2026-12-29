import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { delayedFetcher } from '../../core/testing/hang.js';
import { fakeBudgetClock } from '../../testing/budgetClock.js';
import { adapter } from './adapter.js';
import { deliveryHandoff } from '../../core/catalog/handoff.js';
import { recognitionAskedCarriers, recognitionCandidates } from '../../core/catalog/recognition.js';
import { detectCarrierMatch } from '../../core/detection/index.js';
import { settleRecognition } from '../../core/recognition/index.js';
import { statusMapAnswer } from '../../core/catalog/statusMaps.js';
import { freightwaysGlobalUrl, OtherShipperJobError, parseFreightwaysGlobal } from './parser.js';
import { viewerText } from '../../testing/viewerText.js';
const NUMBER = 'NZC974682511', GSS = 'GSS97468251036814', ACCOUNT = '0004321-' + NUMBER;
const fixture = () => readFileSync(new URL('./fixtures/tracking.html', import.meta.url), 'utf8');
describe('Freightways Global inbound history', () => {
  it('binds whole aliases and its own forwarding leg with every scan on the page\'s New Zealand clock', () => {
    const result = parseFreightwaysGlobal(fixture(), NUMBER);
    expect(result).toMatchObject({ current_stage: 'delivered', last_update: '2026-07-04T10:54:00+12:00', delivered_at: '2026-07-04T10:54:00+12:00', weight_kg: 1.25, destination_country: 'NZ' });
    expect(result.events).toHaveLength(7);
    expect(result.events!.map(event => event.stage)).toEqual(['delivered', 'out_for_delivery', 'in_transit', 'in_transit', undefined, undefined, 'registered']);
    // The label's allocation too, which the page places at the sender's town abroad.
    expect(result.events!.at(-1)!.time).toBe('2026-07-03T05:20:00+12:00');
    expect(result.events!.every(event => event.time!.endsWith('+12:00') && event.time_zone === 'Pacific/Auckland' && event.time_zone_basis === 'carrier')).toBe(true);
    expect(JSON.stringify(result)).not.toContain('PRIVATE'); expect(JSON.stringify(result)).not.toContain(NUMBER + '01');
    expect(result).not.toHaveProperty('delivery_tracking_number'); expect(result).not.toHaveProperty('delivery_carrier');
    expect(deliveryHandoff('freightways-global', NUMBER, result)).toBeNull();
    for (const alias of [GSS, ACCOUNT]) expect(parseFreightwaysGlobal(fixture(), alias)).toMatchObject({ canonical_tracking_number: NUMBER, events: result.events });
    expect(freightwaysGlobalUrl(ACCOUNT.replace('-', ''))).toContain(ACCOUNT);
  });
  it('rejects mixed identities, another parcel, changed clocks and another service', () => {
    for (const [from, to, kind] of [
      [`Tracking: ${NUMBER}`, 'Tracking: NZC974682512', 'schema'],
      [ACCOUNT, '0004321-NZC974682512', 'schema'],
      [NUMBER + '01 (Parcel# 1)', 'NZC97468251201 (Parcel# 1)', 'schema'],
      ['10:54 am', '25:54 am', 'schema'], ['Saturday, 4 July 2026', 'Friday, 30 February 2026', 'schema'],
      ['IsFGInternational', 'Other account', 'indeterminate'], ['<div class="col-md-3">1</div>', '<div class="col-md-3">2</div>', 'indeterminate'], ['Customs cleared in NZ', 'Processing update', 'indeterminate'],
    ] as const) expect(() => parseFreightwaysGlobal(fixture().replace(from, to), NUMBER)).toThrow(expect.objectContaining({ kind }));
  });
  it('keeps expired/unknown inconclusive and never mistakes a missing history for absence', () => {
    expect(() => parseFreightwaysGlobal('<h3>Search</h3><p>No results found</p>', NUMBER)).toThrow(expect.objectContaining({ kind: 'indeterminate', reason: 'expired_or_unknown' }));
    expect(() => parseFreightwaysGlobal(fixture() + '<p>No results found</p>', NUMBER)).toThrow(expect.objectContaining({ kind: 'schema' }));
    expect(statusMapAnswer({ carrier: 'freightways-global', description: 'Customs Data received – shipment on route to destination country' })).toMatchObject({ kind: 'intentional_gap' });
    expect(detectCarrierMatch(NUMBER)).toMatchObject({ candidates: ['dai-post', 'nz-couriers'], preferred: ['dai-post'] });
    expect(recognitionCandidates(NUMBER).map(item => item.carrier)).not.toContain('freightways-global');
  });
  it('validates beyond the projection cap, keeps the recipient a scan names and stages it without them', () => {
    const extra = Array.from({ length: 101 }, (_, i) => `<tr><td></td><td class="time">1:00 am</td><td>Processing ${i}</td><td></td><td></td></tr>`).join('');
    const html = fixture().replace('</tbody>', extra + '</tbody>');
    expect(parseFreightwaysGlobal(html, NUMBER)).toMatchObject({ history_truncated: true, events: expect.any(Array) });
    expect(parseFreightwaysGlobal(html, NUMBER).events).toHaveLength(100);
    expect(() => parseFreightwaysGlobal(html.replace('Processing 100', 'PRIVATE@invalid.example'), NUMBER)).toThrow(expect.objectContaining({ kind: 'schema' }));
    const changed = fixture().replace('Delivered', 'Processing update. Recipient: PRIVATE');
    const result = parseFreightwaysGlobal(changed, NUMBER); expect(result.status).toBe('unknown');
    expect(result).toMatchObject({ last_status_text: 'Processing update. Recipient: PRIVATE', receiver_name: 'PRIVATE' });
    expect(viewerText(result)).not.toContain('PRIVATE');
    const signed = parseFreightwaysGlobal(fixture().replace('Delivered', 'Delivered Signed by: SAMPLE PERSON'), NUMBER);
    expect(signed).toMatchObject({ status: 'delivered', last_status_text: 'Delivered Signed by: SAMPLE PERSON', signed_by: 'SAMPLE PERSON' });
    expect(viewerText(signed)).not.toContain('SAMPLE PERSON');
    // The name of who took the parcel; a spot at the address is no one's name, and a depot no delivery.
    const received = (words: string) => parseFreightwaysGlobal(fixture().replace('Delivered', words), NUMBER);
    expect(received('Delivered to SAMPLE')).toMatchObject({ status: 'delivered', last_status_text: 'Delivered to SAMPLE', signed_by: 'SAMPLE' });
    expect(received('Delivered to letterbox')).toMatchObject({ status: 'delivered', delivery_note: 'letterbox' });
    expect(viewerText(received('Delivered to letterbox'))).not.toContain('letterbox');
    expect(received('Delivered to recipient')).not.toHaveProperty('delivery_note');
    expect(received('Delivered Recipient: SAMPLE PERSON Signed by: SAMPLE NEIGHBOUR')).toMatchObject({ receiver_name: 'SAMPLE PERSON', signed_by: 'SAMPLE NEIGHBOUR' });
    expect(received('Delivered to letterbox').signed_by).toBeUndefined();
    expect(received('Delivered to rural depot').current_stage).toBeUndefined();
    expect(received('Held for Customs Clearance')).toMatchObject({ status: 'in_transit', current_stage: 'customs', current_stage_source: 'carrier_map' });
    // The rural hand-over point, days before the contractor's delivery.
    const rural = received('Delivered. This parcel has reached the rural/non-urban hand-over point. Please allow an additional 1-2 working days for delivery.');
    expect(rural).toMatchObject({ status: 'in_transit', current_stage: 'in_transit' });
    expect(rural).not.toHaveProperty('delivered_at');
    // Another courier has it, or its sender again: no delivery to the recipient, and no one's name.
    for (const words of ['Delivered to Sample Couriers', 'Delivered to sender']) {
      expect(received(words).current_stage, words).toBeUndefined();
      expect(received(words).signed_by, words).toBeUndefined();
    }
    const called = parseFreightwaysGlobal(fixture().replace('On courier vehicle for delivery', 'On courier vehicle for delivery Phone: 0000000000'), NUMBER);
    expect(called.events![1]).toMatchObject({ description: 'On courier vehicle for delivery Phone: 0000000000', stage: 'out_for_delivery' });
    expect(parseFreightwaysGlobal(fixture().replace('Blenheim', '1 Sample Road, Blenheim'), NUMBER).events![0]!.location).toBe('1 Sample Road, Blenheim');
  });
  it('reads a Post Haste label from the day it is allocated, before customs, and through its delivery', () => {
    const LABEL = 'PHC999000107', html = readFileSync(new URL('./fixtures/post-haste.html', import.meta.url), 'utf8');
    const result = parseFreightwaysGlobal(html, LABEL);
    expect(result).toMatchObject({ status: 'pending', current_stage: 'registered', last_status_text: 'Tracking number allocated & order ready',
      last_update: '2026-12-09T00:20:00+13:00', service_name: '2 Day Inter Island', weight_kg: 2.4, destination_country: 'NZ' });
    expect(result.events).toEqual([{ time: '2026-12-09T00:20:00+13:00', time_zone: 'Pacific/Auckland', time_zone_basis: 'carrier', description: 'Tracking number allocated & order ready', location: 'SHAANXI', stage: 'registered', stage_source: 'carrier_map' }]);
    for (const alias of ['GSS99900010700001', '0004321PHC999000107']) expect(parseFreightwaysGlobal(html, alias)).toMatchObject({ canonical_tracking_number: LABEL, events: result.events });
    expect(freightwaysGlobalUrl('0004321PHC999000107')).toContain('id=0004321-PHC999000107');
    const photo = '<div class="event-attachments"><div class="thumbnail"><a href="https://example.invalid/photo"><span class="thumbnail-view-icon">+</span></a><img src="https://example.invalid/photo" alt="Photo"></div></div>';
    const scan = (time: string, activity: string, location: string, carrier = '') => `<tr><td>&nbsp;</td><td class="time">${time}</td><td> ${activity} </td><td>${location}</td><td>${carrier && `<a href="https://example.invalid/PRIVATE">${carrier}</a>`}</td></tr><tr class="detaillines"><td>&nbsp;</td><td>PHC99900010701 (Parcel# 1)</td><td>&nbsp;</td><td>&nbsp;</td><td>&nbsp;</td></tr>`;
    const delivered = html.replace('<tbody>', '<tbody><tr><td colspan="5">Tuesday, 15 December 2026</td></tr>' + scan('9:47 am', 'Delivered ' + photo, 'CHRISTCHURCH (CHC)', 'Post Haste')
      + scan('8:21 am', 'On courier vehicle for delivery', 'CHRISTCHURCH (CHC)', 'Post Haste') + '<tr><td colspan="5">Monday, 14 December 2026</td></tr>'
      + scan('6:13 pm', 'CBIN Internal Code Only', 'WLG Depot Scanner (WLG)') + scan('5:11 pm', 'Picked up', 'Airport (AKL)')
      + scan('3:23 pm', 'Handed over to final mile carrier.', 'NZ') + scan('3:22 pm', 'Customs cleared in NZ', 'NZ'));
    const after = parseFreightwaysGlobal(delivered, LABEL);
    expect(after).toMatchObject({ status: 'delivered', last_status_text: 'Delivered', last_update: '2026-12-15T09:47:00+13:00' });
    // The courier takes the parcel up after customs and the hand-over to it: no acceptance.
    expect(after.events!.map(event => event.stage)).toEqual(['delivered', 'out_for_delivery', 'in_transit', 'in_transit', 'in_transit', 'in_transit', 'registered']);
    // Post Haste is the delivery carrier from its first scan on, asked about the label whichever alias was given.
    expect(result).not.toHaveProperty('delivery_carrier');
    expect(after).toMatchObject({ delivery_carrier: 'post-haste' }); expect(after).not.toHaveProperty('delivery_tracking_number');
    for (const asked of [LABEL, 'GSS99900010700001', '0004321PHC999000107']) {
      expect(deliveryHandoff('freightways-global', asked, parseFreightwaysGlobal(delivered, asked)), asked).toEqual({ carrier: 'post-haste', number: LABEL, basis: 'partner' });
    }
    const handed = delivered.replaceAll('>Post Haste</a>', '></a>');
    expect(parseFreightwaysGlobal(handed, LABEL)).not.toHaveProperty('delivery_carrier');
    expect(JSON.stringify(after)).not.toContain('PRIVATE'); expect(JSON.stringify(after)).not.toContain('example.invalid');
    expect(() => parseFreightwaysGlobal(html.replace('PHC99900010701', 'PHC99900010801'), LABEL)).toThrow(expect.objectContaining({ kind: 'schema' }));
    expect(() => parseFreightwaysGlobal(html.replace('<br>0004321-PHC999000107', '<br>0004321-NZC999000107'), LABEL)).toThrow(expect.objectContaining({ kind: 'schema' }));
  });
  it('reads the barcode of a label\'s parcel, the label and two digits, as the label, and asks the page for the label', async () => {
    const BARCODE = NUMBER + '01', whole = parseFreightwaysGlobal(fixture(), NUMBER);
    expect(parseFreightwaysGlobal(fixture(), BARCODE)).toEqual({ ...whole, canonical_tracking_number: NUMBER });
    expect(freightwaysGlobalUrl(BARCODE)).toBe(freightwaysGlobalUrl(NUMBER));
    expect(detectCarrierMatch(BARCODE)).toMatchObject({ carrier: 'unknown', confidence: 'low', candidates: ['freightways-global', 'nz-couriers'], preferred: [] });
    for (const countryHint of [undefined, 'NZ', 'CN']) expect(recognitionAskedCarriers(BARCODE, { countryHint })).toEqual(['freightways-global', 'nz-couriers']);
    // The page holds the way from abroad, New Zealand Couriers' lookup its own part.
    const known = recognitionCandidates(BARCODE).map((candidate) => ({ ...candidate, status: 'known' as const, lastActivityAt: '2026-07-04T00:00:00Z' }));
    expect(settleRecognition(known, new Date('2026-07-05T00:00:00Z'))).toEqual({ carrier: 'freightways-global', choices: [] });
    for (const near of [NUMBER + '00', NUMBER + '1', NUMBER + '011']) expect(detectCarrierMatch(near).candidates, near).not.toContain('freightways-global');
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(new Response(fixture(), { status: 200, headers: { 'Content-Type': 'text/html' } }));
    await expect(adapter({ recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null, fetcher }).recognize!(BARCODE, {})).resolves.toMatchObject({ known: true });
    expect(fetcher).toHaveBeenCalledTimes(1);
  });
  it('reads a delivery whose scan shows photos without the thumbnails', () => {
    const photo = '<div class="event-attachments"><div class="thumbnail"><a href="https://example.invalid/photo"><span class="thumbnail-view-icon">+</span></a></div></div>';
    expect(parseFreightwaysGlobal(fixture().replace('<td>Delivered</td>', `<td> Delivered ${photo}</td>`), NUMBER)).toMatchObject({ status: 'delivered', last_status_text: 'Delivered' });
  });
  it('asks about a PHC label beside Post Haste, whose own lookup knows it only once it reaches New Zealand, and takes a parcel both know', () => {
    expect(detectCarrierMatch('PHC999000107')).toMatchObject({ preferred: [], candidates: expect.arrayContaining(['post-haste', 'freightways-global']) });
    const known = recognitionCandidates('PHC999000107', { countryHint: 'NZ' })
      .map((candidate) => ({ ...candidate, status: 'known' as const, lastActivityAt: '2026-12-20T00:00:00Z' }));
    const both = known.filter(({ carrier }) => ['post-haste', 'freightways-global'].includes(carrier));
    expect(settleRecognition(both, new Date('2026-12-21T00:00:00Z'))).toEqual({ carrier: 'freightways-global', choices: [] });
    for (const countryHint of [undefined, 'NZ']) expect(recognitionAskedCarriers('PHC999000107', { countryHint }).slice(0, 2)).toEqual(['post-haste', 'freightways-global']);
    expect(recognitionAskedCarriers('PHC999000107', { countryHint: 'CA' })[0]).toBe('purolator');
  });
  it('suggests and asks about a PHC label printed after the sender\'s account, which its page answers with the label', async () => {
    const ALIAS = '0004321PHC999000107', html = readFileSync(new URL('./fixtures/post-haste.html', import.meta.url), 'utf8');
    expect(detectCarrierMatch(ALIAS)).toMatchObject({ carrier: 'unknown', confidence: 'low', candidates: ['freightways-global'] });
    for (const countryHint of [undefined, 'NZ']) expect(recognitionAskedCarriers(ALIAS, { countryHint })).toEqual(['freightways-global']);
    for (const near of ['0004321PHC99900010', '0004321PHC9990001070', '0004321NZC999000107', 'A004321PHC999000107', '0000000000000PHC999000107']) {
      expect(detectCarrierMatch(near).candidates ?? [], near).not.toContain('freightways-global');
    }
    const environment = { recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null,
      fetcher: vi.fn<typeof fetch>().mockResolvedValue(new Response(html, { status: 200, headers: { 'Content-Type': 'text/html' } })) } as never;
    await expect(adapter(environment).recognize!(ALIAS, {})).resolves.toMatchObject({ known: true });
  });
  it('asks about a GSS alias in New Zealand, and reads another GoSweetSpot shipper\'s job under one as not its own', async () => {
    expect(detectCarrierMatch(GSS)).toMatchObject({ carrier: 'unknown', confidence: 'low', candidates: ['freightways-global'] });
    for (const countryHint of [undefined, 'NZ']) expect(recognitionAskedCarriers(GSS, { countryHint })).toEqual(['freightways-global']);
    expect(recognitionAskedCarriers(GSS, { countryHint: 'AU' })).not.toContain('freightways-global');
    for (const near of ['GSS9746825103681', 'GSS974682510368140', 'GS997468251036814', 'GSS97468251036814A']) expect(detectCarrierMatch(near).candidates, near).not.toContain('freightways-global');
    const domestic = fixture().replaceAll(NUMBER, 'QXH9990001');
    expect(() => parseFreightwaysGlobal(domestic, GSS)).toThrow(OtherShipperJobError);
    const environment = (body: string) => ({ recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null,
      fetcher: vi.fn<typeof fetch>().mockResolvedValue(new Response(body, { status: 200, headers: { 'Content-Type': 'text/html' } })) }) as never;
    await expect(adapter(environment(domestic)).recognize!(GSS, {})).resolves.toEqual({ known: false });
    await expect(adapter(environment(fixture())).recognize!(GSS, {})).resolves.toMatchObject({ known: true });
  });
  it('recognizes a PHC label its page shows, and not one its search does not find', async () => {
    const html = readFileSync(new URL('./fixtures/post-haste.html', import.meta.url), 'utf8');
    const environment = (body: string) => ({ recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null,
      fetcher: vi.fn<typeof fetch>().mockResolvedValue(new Response(body, { status: 200, headers: { 'Content-Type': 'text/html' } })) }) as never;
    await expect(adapter(environment(html)).recognize!('PHC999000107', {})).resolves.toMatchObject({ known: true });
    await expect(adapter(environment('<h3>Search</h3><p>No results found</p>')).recognize!('PHC999000107', {})).resolves.toEqual({ known: false });
    const unused = vi.fn<typeof fetch>();
    await expect(adapter({ recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null, fetcher: unused }).recognize!('PHC99900010', {})).resolves.toEqual({ known: false });
    expect(unused).not.toHaveBeenCalled();
  });
  it('waits for a slow page inside recognition’s short budget, and halves a longer one for a retry', async () => {
    const html = readFileSync(new URL('./fixtures/post-haste.html', import.meta.url), 'utf8');
    const clock = fakeBudgetClock();
    const slow = delayedFetcher([{ afterMs: 2_500, reply: () => new Response(html, { status: 200, headers: { 'Content-Type': 'text/html' } }) }]);
    const environment = (fetcher: typeof fetch) => ({ recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null, fetcher }) as never;
    await expect(clock.settle(adapter(environment(slow.fetcher)).recognize!('PHC999000107', { budgetMs: 3_000 }))).resolves.toMatchObject({ known: true });
    expect(slow.fetcher).toHaveBeenCalledTimes(1);
    const hung = delayedFetcher([{ afterMs: Infinity }, { afterMs: Infinity }]);
    const started = performance.now();
    await expect(clock.settle(adapter(environment(hung.fetcher)).track({ number: NUMBER }, { budgetMs: 15_000 }))).rejects.toThrow();
    expect(hung.ended.map(at => at - started)).toEqual([7_500, 15_000]);
  });
});
