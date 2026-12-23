import { describe, expect, it } from 'vitest';
import { UniversalTracker } from '../../providers/universal.js';
import { sameInstantIdentityPolicy } from '../catalog/eventIdentity.js';
import { normalizeCarrierResult } from './index.js';
import { plainWords } from './plainWords.js';

const ARRIVED = 'The shipment has arrived in the destination country/destination area.';

describe('plainWords', () => {
  it.each([
    ['Delivered (Any questions? Please <a href="https://post.example/contact">contact us</a>)', 'Delivered (Any questions? Please contact us)'],
    ['Label created.<br><br> We will update you', 'Label created. We will update you'],
    ['Left with<BR/>a neighbour', 'Left with a neighbour'],
    ['<p>Handed over</p><p>Example Town</p>', 'Handed over Example Town'],
    ["<b><a href='/Contact?id=1'>CARD LEFT</a></b>", 'CARD LEFT'],
    ['<B>Held</B> at the depot', 'Held at the depot'],
    ['Held. See <a href="https://post.example/a-link-cut-by-the-fe', 'Held. See'],
    ['&lt;b&gt;Held&lt;/b&gt;', 'Held'],
    ['Departed USPS Facility -&gt; Your item departed', 'Departed USPS Facility -> Your item departed'],
    ['J&amp;T courier', 'J&T courier'],
    ['We&#39;re sorry, it&#x2019;s late&nbsp;today', "We're sorry, it’s late today"],
    ['En tr&aacute;nsito a Logro&ntilde;o, &Aacute;rea 2', 'En tránsito a Logroño, Área 2'],
    [`${ARRIVED} (homepage / online shipment tracking: <a href='https://post.example/?id=1' class='arrowlink' target='_blank'><span class='arrow'>https://post.example/?id=1</span></a>)`, ARRIVED],
    [`${ARRIVED} (Homepage / online shipment tracking: https://post.example/?id=1 )`, ARRIVED],
    [`${ARRIVED} (Homepage / online shipment tracking: )`, ARRIVED],
    ['Your shipment will be delivered by our logistics partner CTT. You can check the delivery status here:', 'Your shipment will be delivered by our logistics partner CTT.'],
    // DHL's own page links these words; what its feed gives, and its copies, have no link.
    ['The aircraft has landed at the airport. Please find more information here.', 'The aircraft has landed at the airport.'],
    ['The shipment cannot be delivered in the destination country /region .Please find more information here.', 'The shipment cannot be delivered in the destination country /region'],
    ['The shipment has departed on flight %XX1234%. Please find more information here.', 'The shipment has departed on flight XX1234.'],
    // A copy of the words in brackets, whole or cut short.
    ['Out for Delivery(中文:Out for Delivery)', 'Out for Delivery'],
    ['Arrived at the sorting center (中文：到达分拨中', 'Arrived at the sorting center'],
    // Clauses with nothing in them.
    ['Delivered by Mailbox, PIN: No, Door NO: -.', 'Delivered by Mailbox.'],
    ['Consegnato, Numero civico: -.', 'Consegnato.'],
    ['Delivered, Receiver Type:【】.', 'Delivered'],
    ['The parcel has been delivered to 【】. Please collect your parcel promptly at 【】 using your pickup code. If you have any questions, please contact the pickup point at 【】.',
      'Please collect your parcel promptly using your pickup code.'],
    ['Entregado (¡Envío entregado! La persona que recibió el envío【】.?Si requieres mayor información, contáctanos)',
      'Entregado (¡Envío entregado! Si requieres mayor información, contáctanos)'],
    ['【Villa Tres】¡Envío entregado! La persona que recibió el envío【】.', '【Villa Tres】¡Envío entregado!'],
    // A character lost after the month.
    ['Flight ETD Dec? 10.', 'Flight ETD Dec 10.'],
    ['The flight has departed Dec? 3.', 'The flight has departed Dec 3.'],
    // The address a recipient corrected is theirs.
    ['Client Correct the Information：{City: Example Town}>>{City: Sample Town}', 'Client Correct the Information'],
  ])('reads %j', (text, expected) => {
    expect(plainWords(text)).toBe(expected);
    expect(plainWords(expected)).toBe(expected);
  });

  it.each([
    '<wrong address>', '<Route Diversion>', '<User refused>', '<A wrong address>', '【<BOG>】 AirPlane clearance finish', 'ETA【<BR>】<<2026-12-01 17:55:54>',
    '<DEL> <TR> <B>', 'Weight < 5 kg > 2 kg', 'Handed to J&T, H&M  and B&Q;', 'AT&T; &lt without its end', 'Scan&unknown;', '&#0; &#133; &#xD800; &#9999999;',
    'Example Shop\n1 Example Street\n00000 Example Town', 'You can check the delivery status here:', 'Held (tracking: https://post.example/?a=1&b=2)',
    'Please find more information here.', 'Discount of 20% on 5% of parcels', '(中文:派送中)', 'Delivered by Mailbox, PIN: Yes, Door NO: 12.', 'Delivered, Receiver Type:【Neighbour】.',
    '¡Envío entregado! La persona que recibió el envío【Sample Recipient】.', 'Flight ETD Dec 10.', 'Did you order in Dec? 10 parcels are left',
    'The parcel has been delivered to 【Example Shop】. Please collect your parcel promptly at 【1 Example Street】 using your pickup code.',
  ])('leaves %j as it is', (text) => {
    expect(plainWords(text)).toBe(text);
  });

  it("keeps a pickup point's lines", () => {
    expect(plainWords('Bits &amp; Bobs\n1  Example Street')).toBe('Bits & Bobs\n1 Example Street');
  });
});

describe('an answer whose words hold HTML', () => {
  const answer = {
    status: 'in_transit', current_stage: 'in_transit', last_status_text: 'Held &amp; <b>checked</b>', sender_name: 'L&#39;Exemple',
    pickup_point: 'Bits &amp; Bobs\n1 Example Street', tracking_url: 'https://post.example/?a=1&amp;b=2',
    events: [
      { time: '2026-12-02T10:00:00Z', description: 'Held &amp; <b>checked</b>', original_description: 'Tenu &amp; <b>v&eacute;rifi&eacute;</b>', location: 'Logro&ntilde;o' },
      { time: '2026-12-01T10:00:00Z', description: '<wrong address>', location: 'Example & Co' },
    ],
  };

  it('is given as plain text, whichever carrier wrote it', () => {
    expect(normalizeCarrierResult(answer)).toMatchObject({
      last_status_text: 'Held & checked', sender_name: "L'Exemple", pickup_point: 'Bits & Bobs\n1 Example Street', tracking_url: answer.tracking_url,
      events: [{ description: 'Held & checked', original_description: 'Tenu & vérifié', location: 'Logroño' }, { description: '<wrong address>', location: 'Example & Co' }],
    });
    expect(answer.events[0]!.description).toBe('Held &amp; <b>checked</b>');
  });

  it("drops an address in a mail link, and reads a copied USPS scan's arrow", async () => {
    const [event] = normalizeCarrierResult({ status: 'in_transit', events: [{ time: '2026-12-01T10:00:00Z',
      description: 'Delivery failed. Contact us at <a href="mailto:help@post.example">help@post.example</a>' }] }).events!;
    expect(event!.description).toBe('Delivery failed. Contact us');
    const tracker = new UniversalTracker({ browserLookup: async () => ({ status: 'in_transit', last_status_text: null, last_update: null, expected_delivery: null,
      events: [{ time: '2026-12-01T10:00:00Z', description: 'Departed USPS Facility -&gt; Your item departed our USPS facility in EXAMPLE CITY, NY 10001 on December 1, 2026 at 10:00 am.' }] }) });
    const result = await tracker.fetchSource('Ship24', 'LX473100296US');
    expect(result).toMatchObject({ events: [{ description: 'Departed USPS Facility' }] });
  });

  it.each(['four-px', 'dhl-ecommerce-es', 'nz-post'])('lets a %s scan take over its row stored with the HTML or the link', (source) => {
    const policy = sameInstantIdentityPolicy(source, { supportsScanMatching: true });
    const incoming = { stage: 'in_transit', description: ARRIVED, location: '', providerCode: '' };
    expect(policy?.matches?.(incoming, { ...incoming,
      description: `${ARRIVED} (homepage / online shipment tracking: <a href='https://post.example/?id=1'><span class='arrow'>https://post.example/?id=1</span></a>)` })).toBe(true);
    expect(policy?.matches?.(incoming, { ...incoming, description: 'Held &amp; checked' })).toBe(false);
  });
});
