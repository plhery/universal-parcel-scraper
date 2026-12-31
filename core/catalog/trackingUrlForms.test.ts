import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { loadNumberCorpus } from '../testing/corpus.js';
import { CARRIERS } from './index.js';
import { normalizeTrackingNumber } from '../detection/normalize.js';
import type { CarrierId } from '../../generated/catalog.js';

interface Form { pattern: string; number?: string; lowercase?: boolean; url?: string }
interface Entry { trackingUrlTemplate?: string; postcodeTrackingUrlTemplate?: string; trackingUrlForms?: Form[] }

/** The catalog as a client in another language gets it: JSON. */
const catalog: Record<CarrierId, Entry> = JSON.parse(readFileSync(new URL('../../data/catalog.json', import.meta.url), 'utf8'));
const entries = Object.entries(catalog) as Array<[CarrierId, Entry]>;

/** The link a client builds from the catalog's data alone. */
function dataLink(entry: Entry, trackingNumber: string, postcode = ''): string | undefined {
  if (!entry.trackingUrlTemplate) return undefined;
  const kept = normalizeTrackingNumber(trackingNumber);
  const form = entry.trackingUrlForms?.find(({ pattern }) => new RegExp(pattern).test(kept));
  let number = trackingNumber;
  if (form) {
    const groups = new RegExp(form.pattern).exec(kept)!;
    number = (form.number ?? '$0').replace(/\$(\d)/g, (_, group) => groups[Number(group)]!);
    if (form.lowercase) number = number.toLowerCase();
  }
  return (form?.url ?? (postcode ? entry.postcodeTrackingUrlTemplate : undefined) ?? entry.trackingUrlTemplate)
    .replaceAll('{postcode}', encodeURIComponent(postcode))
    .replaceAll('{trackingNumber}', encodeURIComponent(number));
}

/** Links that the data does not give: the library builds them, and so does every client. */
const BUILT_IN_CODE: Partial<Record<CarrierId, string>> = {
  'amazon-logistics': 'opens the marketplace that an order or tracking number names',
  'amazon-shipping': 'opens the marketplace that a tracking number names',
  yanwen: 'carries the signature that its form makes',
};
/** Its page takes the postcode after a 12-character number only, in its country's own form, so code adds it. */
const POSTCODE_IN_CODE: CarrierId = 'colis-prive';

// Synthetic numbers, as they are kept, and the address that opens each.
const LINKS: Array<[carrier: CarrierId, kept: string, link: string]> = [
  ['aqx-logistics', 'HF0000000F', 'https://aqxlogistics.com/track?id=HF-0000000F'],
  ['asap-couriers', 'A00000001', 'https://asapcouriers.gr/tracking?number=A-00000001'],
  ['bjs-home-delivery', 'B00000000001', 'https://track.bjshomedelivery.com/?parcel-id=B0000000-0001'],
  ['border-express', 'ABCDBX00000000001001', 'https://bexonline.borderexpress.com.au/bxo/track?consignmentNumber=ABCD000001'],
  ['border-express', 'ABCDBX00012345678001', 'https://bexonline.borderexpress.com.au/bxo/track?consignmentNumber=ABCD12345678'],
  ['brt', '000000000001', 'https://vas.brt.it/vas/sped_det_show.hsm?referer=sped_numspe_par.htm&Nspediz=000000000001&RicercaNumeroSpedizione=Ricerca&lang=en'],
  ['brt', 'BRT000000000001', 'https://vas.brt.it/vas/sped_det_show.hsm?referer=sped_numspe_par.htm&Nspediz=000000000001&RicercaNumeroSpedizione=Ricerca&lang=en'],
  ['brt', '000000000000001', 'https://vas.brt.it/vas/sped_det_show.hsm?referer=sped_numspe_par.htm&ChiSono=000000000000001&RicercaChiSono=Ricerca&lang=en'],
  ['brt', '000000000000001008', 'https://vas.brt.it/vas/sped_det_show.hsm?referer=sped_numspe_par.htm&ChiSono=000000000000001&RicercaChiSono=Ricerca&lang=en'],
  ['brt', 'EOB00000000000000001', 'https://vas.brt.it/vas/sped_det_show.hsm?referer=sped_numspe_par.htm&ChiSono=EOB00000000000000001&RicercaChiSono=Ricerca&lang=en'],
  ['c-chez-vous', 'AB00000000175001', 'https://www.cchezvous.fr/suivi-colis/AB000000001--75001'],
  ['cdl', '0000000001', 'https://apps.cdldelivers.com/Tracking-Page/track?id=000000000-1'],
  ['correo-argentino', 'CP000000005AR', 'https://www.correoargentino.com.ar/formularios/ondnc'],
  ['correo-argentino', 'RR000000005CN', 'https://www.correoargentino.com.ar/formularios/oidn?id=RR000000005CN'],
  ['dex-pk', 'PKDEX000000001', 'https://www.dex.com.pk/tracking?references=PK-DEX000000001'],
  ['djoulde-group', 'DJG20260001', 'https://www.trackingdjouldegroup.com/track?q=DJG-2026-0001'],
  ['djoulde-group', 'DJG202600000001', 'https://www.trackingdjouldegroup.com/track?q=DJG-2026-00000001'],
  ['e24metro-ca', '0A0B0C0D0E0F01', 'https://tracking-ca.fareye.co/universal-search?encodedString=Qg8NNI2PxmSa3TWy2asu6u3MzTI0ThS54ELjfozEWy2Wvg%3D%3D&lang=en&param1=0A0B0C-0D0E0F01'],
  ['ecoscooting', 'ESP00000123400000000001', 'https://ecoscooting.com/tracking/CNESP00000123400000000001'],
  ['ecoscooting', 'PRT00000001234000000001', 'https://ecoscooting.com/tracking/CNPRT00000001234000000001'],
  ['fedex', '9261299999999900000010', 'https://www.fedex.com/fedextrack/?trknbr=61299999999900000010'],
  ['energia-tk', '0000000001', 'https://nrg-tk.pro/client/tracking/#000-0000001'],
  ['energia-tk', '00000000001R', 'https://nrg-tk.pro/client/tracking/#0000-0000001R'],
  ['eurodis', '0000000000001', 'https://eurodis.com/track-trace'],
  ['flippost', '0000001', 'https://flippost.com/instruments/online/?number=000-0001'],
  ['flippost', '000000001', 'https://flippost.com/instruments/online/?number=00-0000001'],
  ['forza-delivery', 'FD000000011', 'https://rastreo.forzadelivery.com/FD00000001'],
  ['four-px', 'LP1000000000001', 'https://track.4px.com/#/result/0/LP1000000000001CN'],
  ['four-px', '4XP0000000000001CN', 'https://track.4px.com/#/result/0/4PX0000000000001CN'],
  ['fsqh', 'QH000000000001', 'http://www.fsqh.hailei2018.com:8082/trackIndex.htm?documentCode=QH000000000001FS'],
  ['global-express-tz', 'GEL2026000001', 'https://globalexpress.co.tz/tracking?number=GEL-2026-000001'],
  ['gofo-fr', 'PK00000000000000000011', 'https://www.gofo.com/fr/tracking-results/?id=PK-0000000000000000001-1'],
  ['gogo-xpress', '0000ABCD0001', 'https://app.gogoxpress.com/track/0000-ABCD-0001'],
  ['gtl-goto', 'TKGTL0000000000A', 'https://gtl.id/tracking?tracking_number=TKGTL-0000000000A'],
  ['haba-trans', 'HTL20260001', 'https://haba-trans.ca/suivi/HTL-2026-0001'],
  ['hellmann', '00000000000000000001', 'https://public-road.tracking.hellmann.net/search/road?hps.collino=00000000000000000001'],
  ['hellmann', '00000001', 'https://public.tracking.hellmann.net/search/00000001'],
  ['inpost', 'JD0000000000000001', 'https://inpost.co.uk/tracking/result?parcel_code=JD0000000000000001'],
  ['inpost', 'JJD0000000000000001', 'https://inpost.co.uk/tracking/result?parcel_code=JJD0000000000000001'],
  ['inpost', '8YDR000000001', 'https://inpost.co.uk/tracking/result?parcel_code=8YDR000000001'],
  ['inpost', '00ABC0000001A001', 'https://inpost.co.uk/tracking/result?parcel_code=00ABC0000001A001'],
  ['intex-paketdienst', '00000001', 'https://www.intex-paketdienst.de/sendungsstatus/index.php?sdnr=0000000-1&mid=1'],
  ['j-and-t-de', '990099999995', 'https://www.jtexpress.de/tracking?q=JTDE990099999995'],
  ['j-and-t-de', 'DE990099999982', 'https://www.jtexpress.de/tracking?q=JTDE990099999982'],
  ['j-and-t', 'JTTH000000000001', 'https://www.jtexpress.co.th/service/track?waybillNo=JTTH000000000001'],
  ['jd-logistics', 'JDA00000000000111', 'https://www.jingdonglogistics.com/Tracking?waybillCodes=JDA000000000001'],
  ['jd-logistics', 'JDAB0000000000122', 'https://www.jingdonglogistics.com/Tracking?waybillCodes=JDAB00000000001'],
  ['joom-logistics', 'EL0002601010001', 'https://joomlogistics.com/en/track?id=EL000-260101-0001'],
  ['jrt', '0000000001MM', 'http://106.53.64.22:8082/trackIndex.htm?documentCode=JRT0000000001MM'],
  ['js-express', 'SEAA0000000001YQ', 'https://www.js-exp.com/EN/index.php?page=19&card_num=JSEAA0000000001YQ'],
  ['khazenly', 'KHABC0001', 'https://track.khazenly.com/?referenceNumber=KH-ABC-0001'],
  ['maersk-ecommerce', 'TYPABCD00000001', 'https://www.trackyourparcel.eu/'],
  ['mbe-es', 'ES00000L00000000T1', 'https://www.mbe.es/es/tracking?c=ES0000-0L-00000000T1'],
  ['mbe-hr', 'HR00000L00000000T1', 'https://www.mbe.hr/tracking/?trackingNumber=HR0000-0L-00000000T1'],
  ['mbe-it', 'IT00000L00000000T1', 'https://www.mbe.it/it/tracking?c=IT0000-0L-00000000T1'],
  ['mandae', 'ZZZZ2601019999999980', 'https://rastreae.com.br/resultado/ZZZZ-2601019999999980'],
  ['nz-couriers', 'NZC99999999801', 'https://nzcouriers.co.nz/track?query=NZC999999998'],
  ['post-haste', 'PHC99999999801', 'https://posthaste.co.nz/track?query=PHC999999998'],
  ['freightways-global', 'NZC97468251101', 'https://track.fgmailconnect.co.nz/?id=NZC974682511'],
  ['mhi', 'MHI000P000000001', 'https://www.trackmail.co.uk/?Tracking=MHI-000-P000000001&command=Track'],
  ['mhi', 'MHI000SHP000000001', 'https://www.trackmail.co.uk/?Tracking=MHI-000-SHP000000001&command=Track'],
  ['mondial-relay', '12123999990102', 'https://www.mondialrelay.fr/suivi-de-colis/?numeroExpedition=121239999901'],
  ['mondial-relay', '12123999999999999999999987', 'https://www.mondialrelay.fr/suivi-de-colis/?numeroExpedition=121239999999'],
  ['moova', '0A0B0C0D00004000800000000000000F', 'https://dashboard.moova.io/external?id=0a0b0c0d-0000-4000-8000-00000000000f'],
  ['ninja-van', 'NJVTT00000000001', 'https://www.ninjaxpress.co/en-id/tracking?id=NJVTT00000000001'],
  ['ninja-van', 'NLIDA00000001', 'https://www.ninjaxpress.co/en-id/tracking?id=NLIDA00000001'],
  ['ninja-van', 'NVIDA0000001', 'https://www.ninjaxpress.co/en-id/tracking?id=NVIDA0000001'],
  ['ninja-van', 'NLMYA00000001', 'https://www.ninjavan.co/en-my/tracking?id=NLMYA00000001'],
  ['ninja-van', 'NLPHA00000001', 'https://www.ninjavan.co/en-ph/tracking?id=NLPHA00000001'],
  ['ninja-van', 'NVSGA0000001', 'https://www.ninjavan.co/en-sg/tracking?id=NVSGA0000001'],
  ['ninja-van', 'NVTHA0000001', 'https://www.ninjavan.co/en-th/tracking?id=NVTHA0000001'],
  ['ninja-van', 'NLVNA00000001', 'https://www.ninjavan.co/en-vn/tracking?id=NLVNA00000001'],
  ['noest', 'ABC00000000001', 'https://app.noest-dz.com/list/t/ABC-000-00000001'],
  ['olva-courier', 'ALIOLVA00000001', 'https://tracking.olvacourier.com/?q=ALI-OLVA00000001'],
  ['orian', '0000000001', 'https://tracking-ecom.orian.com/CargoTracking/public-tracking/search?searchKey=000000000-1'],
  ['ozon-logistics', '0000000000001', 'https://tracking.ozon.ru/?track=00000000-0000-1'],
  ['ozon-logistics', '000000000000001', 'https://tracking.ozon.ru/?track=0000000000-0000-1'],
  ['pack-man', 'A00000001', 'https://asapcouriers.gr/tracking?number=A-00000001'],
  ['paperfly', '0101260001A1B1', 'https://go.paperfly.com.bd/track/order/010126-0001-A1-B1'],
  ['paperfly', 'Z0101260001A1B1', 'https://go.paperfly.com.bd/track/order/Z-010126-0001-A1-B1'],
  ['paperfly', 'PFLBDAB0000000001', 'https://go.paperfly.com.bd/track/order/PFL-BD-AB-0000000001'],
  ['paxel', 'TSPX00000000001', 'https://paxel.co/id/lacak-pengiriman?awb_req=TSPX-00000000001'],
  ['paxel', 'EM0000000001202601011AAAAAA', 'https://paxel.co/id/lacak-pengiriman?awb_req=EM.0000000001-20260101-1-AAAAAA'],
  ['pds-direct', '0A0B0C0D00004000800000000000000F', 'https://webportal.pdsdirect.co.uk/tracktrace?reference=0A0B0C0D-0000-4000-8000-00000000000F'],
  ['pony-express', '0000000001', 'https://www.ponyexpress.ru/support/servisy-samoobsluzhivaniya/track/?_&trace_ids=00-0000-0001'],
  ['pony-express', 'RU260101000001', 'https://www.ponyexpress.ru/support/servisy-samoobsluzhivaniya/track/?_&trace_ids=RU260101-000001'],
  ['postlogistics', '00000000001', 'https://tt.swisspost-cargo.com/public/trackandtrace/00000000-001'],
  ['rhenus-it', '00000000001', 'https://tracking.rhenusitalia.it/rhenus/tracking.jsf?s=000000000-01'],
  ['sapx-express', 'TKP010000000A', 'https://www.sapx.id/id/cek-awb/TKP01-0000000A'],
  ['senpex', '0A0B0C0D00004000800000000000000F', 'https://web.senpex.com/t2/0A0B0C0D-0000-4000-8000-00000000000F'],
  ['senpex', 'ABC0001', 'https://web.senpex.com/t2/abc0001'],
  ['spediamo', 'A000000000001', 'https://spediamo.it/ext/tracking?code=A000-000-000-001'],
  ['sway', 'SWY000000001', 'https://track.shipsway.com/SWY-000000001'],
  ['sway', 'C000000000000000000A', 'https://track.shipsway.com/c000000000000000000a'],
  ['tas-courier', 'V0000001', 'https://www.tascourier.gr/track?v=V-0000001'],
  ['tforce-freight', '2205123456782', 'https://www.tforcefreight.com/ltl/apps/Tracking?proNumbers=123456782'],
  ['the-courier-guy', 'DD0000A1', 'https://portal.thecourierguy.co.za/track?ref=DD-0000A1'],
  ['tnt', 'GE000000001WW', 'https://www.tnt.com/express/en_gb/site/shipping-tools/tracking.html?searchType=con&cons=000000001'],
  ['tnt-it', 'ZZ999999807', 'https://www.tnt.it/tracking/getTrack.html?wt=1&consigNos=ZZ99999980'],
  ['tuodatong', 'TDT0000000001', 'https://www.tuodatong56.com/tms/trackIndex.htm?documentCode=TDT0000000001CN'],
  ['upaya', 'ABCDEF00010000001', 'https://upaya.com.np/track/?tracking=ABCDEF0001-0000001'],
  ['x-express-rs', '000000000001', 'https://www.x-express.rs/korisnicki-panel/pracenje-posiljke/00-0000000001'],
  ['yandex-delivery', 'LO000000001', 'https://dostavka.yandex.ru/ndd/tracking/?order_tracking_id=LO-000000001'],
  ['zr-express', '00000001ZR', 'https://www.zrexpress.net/suivi?tn=00-000001-ZR'],
  ['zr-express', '000000000001ZR', 'https://www.zrexpress.net/suivi?tn=00-0000000001-ZR'],
];

describe('the tracking links of the catalog\'s data', () => {
  it('writes each layout as its carrier\'s page takes it', () => {
    for (const [carrier, kept, link] of LINKS) {
      expect(normalizeTrackingNumber(kept), carrier).toBe(kept);
      expect(CARRIERS[carrier].trackingUrl!(kept), carrier).toBe(link);
      expect(dataLink(catalog[carrier], kept), carrier).toBe(link);
    }
  });

  it('has a synthetic number above for each form', () => {
    const unused = entries.flatMap(([id, { trackingUrlForms = [] }]) => {
      const first = new Set(LINKS.filter(([carrier]) => carrier === id)
        .map(([, kept]) => trackingUrlForms.findIndex(({ pattern }) => new RegExp(pattern).test(kept))));
      return trackingUrlForms.filter((_, index) => !first.has(index)).map(({ pattern }) => `${id} ${pattern}`);
    });
    expect(unused).toEqual([]);
  });

  it('gives the link the library gives, for every carrier and number', () => {
    const samples = new Map<string, string[]>();
    for (const { carrier, number } of loadNumberCorpus()) samples.set(carrier, [...samples.get(carrier) ?? [], number]);
    const differing: string[] = [];
    for (const [id, entry] of entries) {
      const { trackingUrl } = CARRIERS[id];
      if (BUILT_IN_CODE[id]) {
        expect(trackingUrl, id).toBeDefined();
        continue;
      }
      const postcodes = entry.postcodeTrackingUrlTemplate && id !== POSTCODE_IN_CODE ? [undefined, '75001', 'SW1A 1AA'] : [undefined];
      const layouts = entry.trackingUrlForms ? LINKS.map(([, kept]) => kept) : [];
      for (const number of [...samples.get(id) ?? [], ...layouts, 'SAMPLE', 'ab-12 / 3']) {
        for (const postcode of postcodes) {
          if (trackingUrl?.(number, postcode) !== dataLink(entry, number, postcode)) differing.push(`${id} ${number} ${postcode}`);
        }
      }
    }
    expect(differing).toEqual([]);
  });

  it('keeps to patterns that every client\'s regular expressions read alike', () => {
    for (const [id, { trackingUrlForms = [] }] of entries) {
      for (const { pattern } of trackingUrlForms) {
        expect(pattern, id).toMatch(/^\^.+\$$/);
        // Digits, literals, sets, groups, counts and look-aheads: no other escape, named group, look-behind or lazy count.
        expect(pattern.replaceAll('\\d', ''), id).not.toContain('\\');
        expect(pattern, id).not.toMatch(/\(\?(?![:=!])|[*+?}][+?]/);
      }
    }
  });

  it('leaves another layout of the carrier as it is given', () => {
    expect(CARRIERS['energia-tk'].trackingUrl!('0000001')).toMatch(/#0000001$/);
    expect(CARRIERS['olva-courier'].trackingUrl!('OLVA00000001')).toMatch(/=OLVA00000001$/);
    // Eight digits fit two of Flip Post's layouts.
    expect(CARRIERS.flippost.trackingUrl!('00000001')).toMatch(/=00000001$/);
  });
});
