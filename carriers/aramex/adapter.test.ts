import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { recognitionAskedCarriers } from '../../core/catalog/recognition.js';
import { statusMapAnswer } from '../../core/catalog/statusMaps.js';
import { detectCarrierMatch } from '../../core/detection/index.js';
import { scanTemplate } from '../../core/status/templates.js';
import { DEFAULT_USER_AGENT } from '../../core/transport/index.js';
import { adapter, AramexTracker } from './adapter.js';
import { aramexDetailUrl, normalizeAramexNumber, parseAramex } from './parser.js';
import { classifyAramexStatus, isAramexNote, statusMap } from './status.js';

const NUMBER = '00000000001';
const html = readFileSync(new URL('./fixtures/delivered.html', import.meta.url), 'utf8');
const overview = (href = '/track/details?q=synthetic') => `<a class="shipment-card" href="${href}"><div class="shipment-num"><h5>${NUMBER}</h5></div></a>`;
describe('Aramex direct tracking', () => {
  it('preserves local clocks without fabricating instants or using the progress rail', () => {
    const result = parseAramex(html, NUMBER);
    expect(result).toMatchObject({ status: 'delivered', last_update: null, last_update_local: '2026-01-03T14:00:00' });
    expect(parseAramex(html.replaceAll('03 Jan 26', '3 Jan 26').replace('>08:00<', '>8:00<'), NUMBER).events?.map(e => e.local_time))
      .toEqual(['2026-01-03T14:00:00', '2026-01-03T08:00:00']);
    expect(result.events?.map(e => e.stage)).toEqual(['delivered', 'out_for_delivery']);
    expect(result.events?.[0]).not.toHaveProperty('time');
    expect(JSON.stringify(result)).not.toMatch(/Example Origin|progress-rail/);
    expect(JSON.parse(readFileSync(new URL('./carrier.json', import.meta.url), 'utf8')).capabilities)
      .toEqual(['history', 'service_name', 'weight', 'delivery_partner', 'delivery_tracking_number', 'destination_country', 'receiver_address']);
  });
  it('takes the status from the newest scan past contact and payment notes', () => {
    const row = (text: string) => `<tr><th class="track-check"></th><td><div class="date-time"><span class="date">03 Jan 26</span><span class="time">15:00</span></div></td><td><div class="addr"><span class="city">Example City</span><span class="country">Example Country</span></div></td><td class="activity">${text}</td></tr>`;
    const withNote = (text: string) => html.replace('</th></tr>\n', `</th></tr>\n${row(text)}`);
    const noted = parseAramex(withNote('Shipment charges paid'), NUMBER);
    expect(noted).toMatchObject({ status: 'delivered', current_stage: 'delivered', last_status_text: 'The shipment has been delivered',
      last_update: null, last_update_local: '2026-01-03T14:00:00' });
    expect(noted.events?.[0]).toMatchObject({ description: 'Shipment charges paid', local_time: '2026-01-03T15:00:00' });
    // The customs declaration's reference tells the recipient nothing.
    expect(parseAramex(withNote('Shipment update: Code 1 | MRN: 26AE0000000000000'), NUMBER).events?.map(e => e.stage)).toEqual(['delivered', 'out_for_delivery']);
    // With notes alone, the newest one speaks and names no step.
    const alone = parseAramex(withNote('Customer ID received').replaceAll('The shipment has been delivered', 'Shipment charges paid')
      .replace(/<td class="activity">(?!Customer|Shipment charges)[^<]*/g, '<td class="activity">Shipment charges paid'), NUMBER);
    expect(alone).toMatchObject({ status: 'unknown', last_status_text: 'Customer ID received' });
    expect(alone).not.toHaveProperty('current_stage');
    expect(parseAramex(withNote('Shipment Confiscated by Customs Authorities'), NUMBER)).toMatchObject({ status: 'exception', current_stage: 'exception' });
    const later = parseAramex(withNote("Shipment is on its way to the final destination's sorting facility and will be updated once ready for collection/delivery"), NUMBER);
    expect(later).toMatchObject({ status: 'in_transit', current_stage: 'in_transit' });
    expect(later.events?.[0]?.stage).toBe('in_transit');
    expect(classifyAramexStatus('Shipment is on its way to the sorting facility of the final destination and will be updated once ready for collection/delivery'))
      .toEqual({ status: 'in_transit', stage: 'in_transit' });
    const readdressed = html.replace('</th></tr>\n', `</th></tr>\n${row('The delivery address has been updated')}${row('Updated delivery address required from customer')}`);
    expect(parseAramex(readdressed, NUMBER)).toMatchObject({ status: 'in_transit', current_stage: 'in_transit' });
  });
  it('takes "Aramex Update", the firm\'s own name and a stand-in for no city', () => {
    const row = (city: string, country: string) => `<tr><th></th><td><div class="date-time"><span class="date">03 Jan 26</span><span class="time">15:00</span></div></td><td><div class="addr"><span class="city">${city}</span><span class="country">${country}</span></div></td><td class="activity">Shipment charges paid</td></tr>`;
    const place = (city: string, country: string) => parseAramex(html.replace('</th></tr>\n', `</th></tr>\n${row(city, country)}`), NUMBER).events?.[0]?.location;
    expect([place('Aramex Update', 'Example Country'), place('Aramex Update', ''), place('Example City', 'Example Country')])
      .toEqual(['Example Country', undefined, 'Example City, Example Country']);
    // The page can write town and country in the country's cell.
    expect([place('', 'ARAMEX, Example Country'), place('', '00000-Dummy, Example Country'), place('Example Warehouse ,', 'Example Country')])
      .toEqual(['Example Country', 'Example Country', 'Example Warehouse, Example Country']);
  });
  it('names the carrier a shipment was forwarded by, and its number', () => {
    const forwarded = (partner: string) => parseAramex(html.replace('</th></tr>\n', `</th></tr>\n<tr><th></th><td><div class="date-time"><span class="date">03 Jan 26</span><span class="time">15:00</span></div></td><td><div class="addr"></div></td><td class="activity">Shipment update: Shipment forwarded by ${partner} under tracking number 1Z999AA10123456784</td></tr>`), NUMBER);
    expect(forwarded('UPS')).toMatchObject({ current_stage: 'in_transit', delivery_carrier: 'ups', delivery_tracking_number: '1Z999AA10123456784' });
    expect(forwarded('Sample Courier')).not.toHaveProperty('delivery_carrier');
    expect(parseAramex(html, NUMBER)).not.toHaveProperty('delivery_tracking_number');
  });
  it('stages the label before Aramex has the parcel, the origin office receipt and the last-mile label', () => {
    expect([
      'Shipper generated a new shipment label, but the shipment has not been handed over to Aramex, yet. Shipment will be updated once collected from shipper and received in Aramex offices',
      'The shipment has been received at our Aramex origin office and will continue its journey to the destination country',
      'Label added to shipment, shipment now waiting to be handed to the last mile courier.',
    ].map((wording) => classifyAramexStatus(wording)?.stage)).toEqual(['registered', 'accepted', 'in_transit']);
  });
  it('stages the shorter wordings of the origin office receipt, its departure and an attempt', () => {
    expect([
      'The shipment has been received at our Aramex origin office and will continue its journey to the destination',
      'The shipment has left the Aramex origin office and is on its way to the destination office',
      "We've attempted to deliver the shipment",
    ].map((wording) => classifyAramexStatus(wording)?.stage)).toEqual(['accepted', 'in_transit', 'failed_attempt']);
  });
  it('stages customs waiting for the customer, a parcel kept for collection, a round without its payment and a return', () => {
    expect([
      'The shipment is currently with customs clearance awaiting further details from the customer',
      "The shipment is currently with customs clearance and the customer's documents are required (KYC)",
      'The shipment is currently with customs clearance and it requires governmental approval',
      'Customs clearance update: The ID/verification papers were unfortunately not accepted New valid KYC documents are required',
      'The shipment is currently under customs clearance process and awaiting duty\\tax payment from the customer',
      'Customs declaration has been issued for inspection',
      'Shipment is Ready For Customer Pickup',
      "We've attempted to deliver the shipment, but unfortunately the payment wasn't ready. Not to worry, the delivery has been rescheduled",
      'The customer could not be reached, contact details are required to complete the delivery',
      'Shipment will be returned to shipper',
    ].map((wording) => classifyAramexStatus(wording)?.stage)).toEqual(['customs', 'customs', 'customs', 'customs', 'customs', 'customs', 'ready_for_pickup',
      'failed_attempt', 'exception', 'exception']);
  });
  it("reads the customer's new delivery day as the parcel on its way, not a failed attempt, and Aramex's messages as notes", () => {
    const redelivery = 'Shipment update: Redelivery request (new address & service Upgrade) made for Sat 03 January 2026 between 08:00 and 10:00';
    expect(classifyAramexStatus(redelivery)?.stage).toBe('in_transit');
    expect(statusMap.stage(null, redelivery.toLowerCase())).toBe('in_transit');
    expect(isAramexNote('Shipment update: Customer Contacted - Payment Request (SMS)')).toBe(true);
    expect(isAramexNote('Consignee contacted to set delivery - Address & Schedule - Email')).toBe(true);
  });
  it('stages the departure from a transit office towards the destination office in transit', () => {
    expect(classifyAramexStatus('The shipment has left the Aramex transit office and is on its way to our Aramex destination office')?.stage)
      .toBe('in_transit');
  });
  it('stages an arrival worded without its leg and a wait at the origin facility in transit, in words of their own', () => {
    for (const [description, id] of [['Shipment arrived at aramex facility', 'arrived_facility'],
      ["There's a delay at the origin facility, the shipment will be updated on departure", 'delayed']] as const) {
      expect(classifyAramexStatus(description)?.stage, description).toBe('in_transit');
      expect(statusMap.stage(null, description.toLowerCase()), description).toBe('in_transit');
      expect(scanTemplate('aramex', { providerCode: null, description, stage: 'in_transit' })?.id, description).toBe(id);
    }
  });
  it("keeps the customer's delivery instructions a note that stages nothing", () => {
    const wording = 'The customer has shared new delivery instructions and the status will be updated once shipment is out for delivery';
    expect(isAramexNote(wording)).toBe(true);
    expect(classifyAramexStatus(wording)).toBeUndefined();
  });
  it('keeps the customs reference recorded beside a transit scan a note, whatever reference it names', () => {
    for (const wording of ['Shipment update: Code 1 | MRN: JSA000000000000', 'Shipment update: Code 12 | MRN: 26AE0000000000000']) {
      expect(isAramexNote(wording), wording).toBe(true);
      expect(statusMapAnswer({ carrier: 'aramex', providerCode: null, description: wording }), wording)
        .toEqual({ kind: 'intentional_gap', note: expect.stringMatching(/keeps the stage/) });
    }
    expect(isAramexNote('Shipment update: Code 1')).toBe(false);
  });
  it('reads the service, weight and destination country from the shipment details', () => {
    const result = parseAramex(html, NUMBER);
    expect(result).toMatchObject({ service_name: 'E-commerce Parcel Express', destination_country: 'KW' });
    expect(result.weight_kg).toBe(0.227);
    expect(result.receiver_address).toBe('Example Destination Town');
    expect(JSON.stringify(result)).not.toMatch(/Example Origin/);
    const kilos = parseAramex(html.replace('0.5 <sup>LB</sup>', '0.5 <sup>KG</sup>'), NUMBER);
    expect(kilos.weight_kg).toBe(0.5);
    const unknown = parseAramex(html.replace('0.5 <sup>LB</sup>', 'n/a').replace('>Kuwait<', '>Atlantis<'), NUMBER);
    expect(unknown).not.toHaveProperty('weight_kg');
    expect(unknown).not.toHaveProperty('destination_country');
    expect(unknown.destination_country_name).toBe('Atlantis');
    const several = parseAramex(html.replace('<span class="shipment-details-data">1</span>', '<span class="shipment-details-data">2</span>'), NUMBER);
    expect(several).not.toHaveProperty('weight_kg');
    expect(several.service_name).toBe('E-commerce Parcel Express');
  });
  it('requires the requested identity in overview and detail and restricts the detail destination', () => {
    expect(aramexDetailUrl(overview(), NUMBER)).toBe('https://www.aramex.com/track/details?q=synthetic');
    for (const value of [overview('https://example.invalid/track/details?q=synthetic'), overview('/other?q=synthetic'), overview() + overview(), overview().replace(NUMBER, '00000000002')]) {
      expect(() => aramexDetailUrl(value, NUMBER)).toThrowError(expect.objectContaining({ kind: 'schema' }));
    }
    expect(() => parseAramex(html.replace(NUMBER, '00000000002'), NUMBER)).toThrowError(expect.objectContaining({ kind: 'schema' }));
  });
  it('distinguishes explicit negatives and malformed responses', () => {
    expect(() => aramexDetailUrl('<div class="track-shipment-list"><h5>No results found with current selection, please enter a different tracking number.</h5></div>', NUMBER))
      .toThrowError(expect.objectContaining({ kind: 'not_found' }));
    expect(() => aramexDetailUrl('<html></html>', NUMBER)).toThrowError(expect.objectContaining({ kind: 'schema' }));
    const value = html.replace('The shipment has been delivered', 'New wording');
    expect(parseAramex(value, NUMBER).events?.[0]).not.toHaveProperty('stage');
    expect(parseAramex(value, NUMBER).status).toBe('unknown');
  });
  it('reads a shipment record without a scan, its rail at Created, as listed without history', () => {
    const record = html.replace(/<table class="collected">[\s\S]*<\/table>/, '')
      .replace('shipment-progess-point start done', 'shipment-progess-point start current done')
      .replace('shipment-progess-point end current done', 'shipment-progess-point end');
    expect(() => parseAramex(record, NUMBER)).toThrowError(expect.objectContaining({ name: 'NoHistoryError', kind: 'indeterminate', reason: 'listed' }));
    // Without the table, a rail past Created, or none, is still a page it cannot read.
    expect(() => parseAramex(html.replace(/<table class="collected">[\s\S]*<\/table>/, ''), NUMBER)).toThrowError(expect.objectContaining({ kind: 'schema' }));
    expect(() => parseAramex(record.replace('start current done', 'start done'), NUMBER)).toThrowError(expect.objectContaining({ kind: 'schema' }));
  });
  it('reads the New York Office on UTC-4 in winter too, and leaves other places their wall clock', () => {
    const office = (city: string) => parseAramex(html.replace('<span class="city">Example City</span><span class="country">Example Country</span>',
      `<span class="city">${city}</span><span class="country">United States</span>`), NUMBER);
    const result = office('New York Office');
    expect(result.events?.[0]).toMatchObject({ local_time: '2026-01-03T14:00:00', time: '2026-01-03T14:00:00-04:00', time_zone: 'Etc/GMT+4', time_zone_basis: 'carrier' });
    expect(result).toMatchObject({ last_update: '2026-01-03T14:00:00-04:00', last_update_local: '2026-01-03T14:00:00' });
    expect(result.events?.[1]).not.toHaveProperty('time');
    expect(office('Bethpage').events?.[0]).not.toHaveProperty('time');
    expect(office('Bethpage').last_update).toBeNull();
  });
  it('preserves distinct invalid clock labels without inventing scan instants', () => {
    const value = html.replaceAll('03 Jan 26', '31 Feb 26')
      .replace("An Aramex Delivery Champion has the shipment and is expected to reach the customer's doorstep shortly", 'The shipment has been delivered');
    const result = parseAramex(value, NUMBER);
    expect(result.events?.map(event => event.provider_time_text)).toEqual(['31 Feb 26 14:00', '31 Feb 26 08:00']);
    expect(result.events?.every(event => !event.time && !event.local_time)).toBe(true);
    expect(result.last_update).toBeNull();
    expect(result.last_update_local).toBeNull();
  });
  it('rejects incomplete or blank scans rather than presenting an older row as current', () => {
    for (const replacement of ['', '<td>Unknown structure</td>']) {
      const value = replacement ? html.replace('<td class="activity">The shipment has been delivered</td>', replacement)
        : html.replace('The shipment has been delivered', '');
      expect(() => parseAramex(value, NUMBER)).toThrowError(expect.objectContaining({ kind: 'schema' }));
    }
  });
  it('fetches exactly the bound detail with one cancellation budget', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValueOnce(new Response(overview())).mockResolvedValueOnce(new Response(html));
    await new AramexTracker({ fetcher }).fetch(NUMBER, { budgetMs: 1000 });
    expect(fetcher.mock.calls.map(c => c[0])).toEqual([`https://www.aramex.com/us/en/track/shipments?ShipmentNumber=${NUMBER}`, 'https://www.aramex.com/track/details?q=synthetic']);
    expect(fetcher.mock.calls.every(c => c[1]?.signal instanceof AbortSignal)).toBe(true);
    expect(fetcher.mock.calls.map(c => new Headers(c[1]?.headers).get('user-agent')))
      .toEqual([DEFAULT_USER_AGENT, DEFAULT_USER_AGENT]);
  });
  it('accepts an explicitly selected ten-digit shipment and still verifies both response identities', async () => {
    const shortNumber = '0000000001';
    const fetcher = vi.fn<typeof fetch>().mockResolvedValueOnce(new Response(overview().replace(NUMBER, shortNumber)))
      .mockResolvedValueOnce(new Response(html.replaceAll(NUMBER, shortNumber)));
    await expect(new AramexTracker({ fetcher }).fetch('00000 00001')).resolves.toMatchObject({ status: 'delivered' });
    expect(fetcher.mock.calls[0]?.[0]).toBe(`https://www.aramex.com/us/en/track/shipments?ShipmentNumber=${shortNumber}`);
    expect(() => parseAramex(html, shortNumber)).toThrowError(expect.objectContaining({ kind: 'schema' }));
    expect(() => aramexDetailUrl(overview(), shortNumber)).toThrowError(expect.objectContaining({ kind: 'schema' }));
  });
  it("accepts a shipper's own waybill of its prefix and digits, as typed in any case, and still verifies both response identities", async () => {
    const own = 'XMPL00001';
    const fetcher = vi.fn<typeof fetch>().mockResolvedValueOnce(new Response(overview().replace(NUMBER, own)))
      .mockResolvedValueOnce(new Response(html.replaceAll(NUMBER, own)));
    await expect(new AramexTracker({ fetcher }).fetch('xmpl 00001')).resolves.toMatchObject({ status: 'delivered' });
    expect(fetcher.mock.calls[0]?.[0]).toBe(`https://www.aramex.com/us/en/track/shipments?ShipmentNumber=${own}`);
    expect(() => aramexDetailUrl(overview(), own)).toThrowError(expect.objectContaining({ kind: 'schema' }));
    for (const value of ['XMPLXMPL', '000000001', '0000000000001', 'X1234', `X${'0'.repeat(30)}`, 'XMPL/00001']) {
      expect(() => normalizeAramexNumber(value)).toThrowError(expect.objectContaining({ kind: 'invalid_input' }));
    }
  });
  it('does not start a detail request after cancellation during the overview', async () => {
    const controller = new AbortController();
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async () => {
      controller.abort(); return new Response(overview());
    });
    await expect(new AramexTracker({ fetcher }).fetch(NUMBER, { signal: controller.signal })).rejects.toThrow();
    expect(fetcher).toHaveBeenCalledOnce();
  });
  it('follows one same-host regional redirect with the exact bound query', async () => {
    const regional = 'https://www.aramex.com/ae/en/track/details?q=synthetic';
    const fetcher = vi.fn<typeof fetch>().mockResolvedValueOnce(new Response(overview()))
      .mockResolvedValueOnce(new Response(null, { status: 302, headers: { Location: regional } }))
      .mockResolvedValueOnce(new Response(html));
    expect((await new AramexTracker({ fetcher }).fetch(NUMBER)).status).toBe('delivered');
    expect(fetcher.mock.calls[2]?.[0]).toBe(regional);
    expect(fetcher.mock.calls[2]?.[1]?.redirect).toBe('error');
    expect(fetcher.mock.calls.map(c => new Headers(c[1]?.headers).get('user-agent')))
      .toEqual([DEFAULT_USER_AGENT, DEFAULT_USER_AGENT, DEFAULT_USER_AGENT]);
  });
  it.each(['https://example.invalid/ae/en/track/details?q=synthetic', '/ae/en/track/details?q=other', '/ae/en/login?q=synthetic'])(
    'rejects an unbound detail redirect: %s', async location => {
      const fetcher = vi.fn<typeof fetch>().mockResolvedValueOnce(new Response(overview()))
        .mockResolvedValueOnce(new Response(null, { status: 302, headers: { Location: location } }));
      await expect(new AramexTracker({ fetcher }).fetch(NUMBER)).rejects.toMatchObject({ kind: 'schema' });
      expect(fetcher).toHaveBeenCalledTimes(2);
    });
  it('preserves throttle and challenge evidence while inspecting detail redirects', async () => {
    for (const status of [429, 403]) {
      const fetcher = vi.fn<typeof fetch>().mockResolvedValueOnce(new Response(overview()))
        .mockResolvedValueOnce(new Response('Access denied', {
          status, headers: { 'Retry-After': '7200', 'Content-Type': 'text/plain' },
        }));
      await expect(new AramexTracker({ fetcher }).fetch(NUMBER)).rejects.toMatchObject({
        kind: status === 429 ? 'rate_limited' : 'challenge', retryAfterMs: 7_200_000,
        diagnostics: { body_signals: ['access_denied'] },
        request: { url: expect.stringMatching(/^https:\/\/www\.aramex\.com\/track\/details\?q=[^&[]+$/) },
      });
      expect(fetcher).toHaveBeenCalledTimes(2);
    }
  });
});

describe('Aramex numbers', () => {
  it('suggests Aramex for ten digits only when the first nine, divided by seven, leave the last', () => {
    // 999999999 leaves 5 after division by seven.
    expect(detectCarrierMatch('9999999995')).toMatchObject({ carrier: 'unknown', confidence: 'low' });
    expect(detectCarrierMatch('9999999995').candidates).toContain('aramex');
    expect(detectCarrierMatch('9999999995').candidates[0]).toBe('dhl-express');
    for (const other of ['9999999994', '999999995', '99999999995']) {
      expect(detectCarrierMatch(other).candidates, other).not.toContain('aramex');
    }
  });

  it('is asked beside DHL Express about ten digits that pass the check, and knows only a number its card lists', async () => {
    expect(recognitionAskedCarriers('9999999995').slice(0, 2)).toEqual(['dhl-express', 'aramex']);
    expect(recognitionAskedCarriers('9999999994')).not.toContain('aramex');
    const recognize = (...pages: string[]) => {
      const fetcher = vi.fn<typeof fetch>();
      for (const page of pages) fetcher.mockResolvedValueOnce(new Response(page));
      return adapter({ fetcher } as never).recognize!(NUMBER, { budgetMs: 1000 });
    };
    await expect(recognize(overview(), html)).resolves.toMatchObject({ known: true });
    await expect(recognize('<div class="track-shipment-list"><h5>No results found with current selection, please enter a different tracking number.</h5></div>'))
      .resolves.toEqual({ known: false });
    // A page without the card or Aramex's own miss is no answer.
    await expect(recognize('<html><body>Checking your browser</body></html>')).rejects.toMatchObject({ kind: 'schema' });
  });
});
