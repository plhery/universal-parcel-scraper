/**
 * The link the library gives for a parcel, pasted back, names that parcel and its carrier.
 *
 * What it is: a sweep of every carrier's own tracking link over its sample numbers, and over its link rules where it has none.
 * What it is not: no request to the page behind a link (testing/trackingLinks.live.test.ts).
 */
import { describe, expect, it } from 'vitest';
import { CARRIER_IDS, type CarrierId } from '../../generated/catalog.js';
import { carrierInfo } from '../catalog/index.js';
import { carrierLinkRules, matchesDomain } from '../catalog/linkRules.js';
import { carrierTrackingNumber, parseTrackingInput } from '../detection/index.js';
import { loadNumberCorpus } from './corpus.js';

/** Carriers whose own link names another carrier or none, and why. */
const NAMED_OTHERWISE: Partial<Record<CarrierId, string>> = {
  '1express': "ComOne Express's page",
  adiexpress: 'etrackie serves other forwarders under the same address',
  'amazon-shipping': "Amazon Logistics' page",
  callcourier: "PostEx's page",
  'chitu-international': "HDGJ's server",
  delivengo: "La Poste's page",
  'dpd-group': "names the country's DPD",
  'gls-ch': "the group's page, which goes to GLS Germany",
  kec: "KEC eCommerce's page",
  'msg-post': 'Veloyd serves many carriers under the same address',
  onex: "most of its links hold another carrier's number",
  'the-delivery-group': 'DocketHub serves many carriers under the same address',
  urbify: "a recipient's link holds a token where the number would be",
};
/** Links no rule reads, so a number no other rule knows is lost with them. */
const UNREAD = new Set<string>(['adiexpress', 'the-delivery-group']);

const SAMPLES = new Map<string, string[]>();
for (const { carrier, number, role } of loadNumberCorpus()) {
  if (role === 'shipment' || role === 'full_barcode') SAMPLES.set(carrier, [...(SAMPLES.get(carrier) ?? []), number]);
}

/** The carrier's link for a sample, unless the link leaves the number out. */
function ownLink(id: CarrierId, sample: string): { number: string; link: string } | undefined {
  const number = carrierTrackingNumber(sample, id);
  const link = carrierInfo(id).trackingUrl?.(number);
  return link && decodeURIComponent(link).includes(number) ? { number, link } : undefined;
}

describe("a carrier's own tracking link", () => {
  it('reads back as the number it was made for', () => {
    const lost = CARRIER_IDS.filter((id) => !UNREAD.has(id)).flatMap((id) => (SAMPLES.get(id) ?? []).flatMap((sample) => {
      const own = ownLink(id, sample);
      if (!own) return [];
      // A link can write its number out, as Ecoscooting's puts "CN" before it, and TK KIT's tracker takes a receipt by its ten digits alone.
      const read = carrierTrackingNumber(parseTrackingInput(own.link).trackingNumber, id);
      return read.includes(own.number) || (/\d{8}/.test(read) && own.number.endsWith(read)) ? [] : [`${id} ${own.link}`];
    }));
    expect(lost).toEqual([]);
  });

  it('names its carrier', () => {
    const otherwise = CARRIER_IDS.filter((id) => {
      const samples = SAMPLES.get(id);
      const links = (samples ?? ['AB12345678']).flatMap((sample) => ownLink(id, sample)?.link ?? []);
      if (links.length === 0) return false;
      if (samples) return !links.some((link) => parseTrackingInput(link).carrier === id);
      // Without a sample to put in the link, a rule on its host is all there is to check.
      return !carrierLinkRules(id).some((rule) => rule.domains.some((domain) => matchesDomain(new URL(links[0]!).hostname, domain)));
    });
    expect(otherwise.sort()).toEqual(Object.keys(NAMED_OTHERWISE).sort());
  });
});
