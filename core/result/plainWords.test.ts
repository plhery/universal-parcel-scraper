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
  ])('reads %j', (text, expected) => {
    expect(plainWords(text)).toBe(expected);
    expect(plainWords(expected)).toBe(expected);
  });

  it.each([
    '<wrong address>', '<Route Diversion>', '<User refused>', '<A wrong address>', '【<BOG>】 AirPlane clearance finish', 'ETA【<BR>】<<2026-12-01 17:55:54>',
    '<DEL> <TR> <B>', 'Weight < 5 kg > 2 kg', 'Handed to J&T, H&M  and B&Q;', 'AT&T; &lt without its end', 'Scan&unknown;', '&#0; &#133; &#xD800; &#9999999;',
    'Example Shop\n1 Example Street\n00000 Example Town', 'You can check the delivery status here:', 'Held (tracking: https://post.example/?a=1&b=2)',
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
