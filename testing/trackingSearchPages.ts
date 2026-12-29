import type { CarrierId } from '../generated/catalog.js';

/**
 * The fields a search page may show, in any frame and open shadow root. Tag
 * widgets such as Tagify (SkyEx) hide their text area under an editable text box,
 * and Patuen's tracker takes numbers in an editable box with a placeholder.
 * YouYi's takes them in an editable box with a form name, and DPX Express's in
 * one whose id names tracking. On phones CodeMirror edits its lines in place,
 * so RTB56 trackers (GoWorld Express) hide their text area behind its editable code box.
 */
export const FIELD_SELECTOR = 'input, textarea, '
  + ':is([contenteditable][role="textbox"], [contenteditable][placeholder], [contenteditable][name], '
  + '[contenteditable][id*="track" i], .CodeMirror-code[contenteditable])'
  + ':not([contenteditable="false"])';

/**
 * Counts the visible, enabled fields that are neither a sign-in field nor the
 * site's own search. It runs in the page, so it uses nothing from outside its
 * body. An input's type is read from the element, which treats an empty or
 * misspelled type (17TRACK, STO) as text.
 */
export function countNumberFields(elements: Element[]): number {
  return elements.filter((element) => {
    const field = element as HTMLInputElement;
    // Japan Post's phone page types its number field as a URL.
    if (field.tagName === 'INPUT' && !/^(?:text|search|tel|number|url)$/.test(field.type)) return false;
    const box = field.getBoundingClientRect();
    if (box.width === 0 || box.height === 0 || getComputedStyle(field).visibility === 'hidden' || field.disabled) return false;
    // A text field marked new-password only turns autofill off (Integraa); it is no sign-in clue.
    const autocomplete = field.getAttribute('autocomplete') ?? '';
    const placeholder = field.getAttribute('placeholder') ?? '';
    const label = [field.name, field.id, placeholder, field.getAttribute('aria-label'),
      /^\s*new-password\s*$/i.test(autocomplete) ? '' : autocomplete].join(' ');
    const signIn = /e-?mail|user ?(?:name|id)|login|password|passwort|mot de passe/i;
    const numberWords = /track|suivi|sendung|colis|parcel|package|shipment|waybill|awb|consignment|container|number|numéro|nummer|número|numero|трек|номер|дугаар|លេខ|运单|運單|单号|單號/i;
    // A placeholder asking for a number outweighs a template's leftover label (Jet Cargo's
    // "Recipient's username"), unless it names a sign-in too or its form takes a password.
    const asksForNumber = numberWords.test(placeholder) && !signIn.test(placeholder)
      && !field.closest('form')?.querySelector('input[type="password"]');
    if (signIn.test(label) && !asksForNumber) return false;
    // A site search is one line; a text area named s (Szhst56) takes a list of numbers.
    const siteSearch = field.tagName !== 'TEXTAREA' && (/^(?:q|query|s|search|keywords?)$/i.test(field.name)
      || /^\s*(?:search|rechercher|suchen|buscar|cerca|szukaj)\b/i.test(field.getAttribute('placeholder') || field.getAttribute('aria-label') || ''));
    return !siteSearch || numberWords.test(label);
  }).length;
}

/**
 * The pages one of the canary's runners opens: `part` is "1/2" for the first of two, and nothing for all of them.
 * Each takes every other page, so both get their share of a slow neighbourhood of the list.
 */
export function pagesOfPart<T>(pages: readonly T[], part?: string): T[] {
  if (!part) return [...pages];
  const [number = 0, parts = 0] = /^([1-9])\/([1-9])$/.exec(part)?.slice(1).map(Number) ?? [];
  if (!number || number > parts) throw new Error(`CANARY_PART reads "1/2" for the first of two parts, not ${JSON.stringify(part)}`);
  return pages.filter((_, index) => index % parts === number - 1);
}

/**
 * The same count as a script for the page, finding the fields with the page's own DOM in the
 * document and its open shadow roots. Playwright's locators need builtins the page may have
 * replaced: AirZeta's and Asiana Cargo's portal defines its own global Map, so every locator there
 * throws. The check falls back to this script then.
 */
export const NUMBER_FIELD_SCRIPT = `(() => {
  const fields = [];
  const visit = (root) => {
    fields.push(...root.querySelectorAll(${JSON.stringify(FIELD_SELECTOR)}));
    for (const element of root.querySelectorAll('*')) if (element.shadowRoot) visit(element.shadowRoot);
  };
  visit(document);
  return (${countNumberFields.toString()})(fields);
})()`;

/**
 * Carriers that link a parcel but have no public page to type its number in.
 * A parcel whose number is hidden shows no link to them.
 */
export const carriersWithoutSearchPage: Partial<Record<CarrierId, string>> = {
  'amazon-logistics': 'Amazon shows its own deliveries only in the buyer\'s account; no public page takes the number',
  bahri: 'bahri.sa\'s cargo tracking page keeps its bill of lading field in a hidden block; no other public page takes a bill',
  'bft-logistik': 't.bftlogistik.dk opens on a sign-in form; a shipment opens only at its own address',
  blueex: 'blue-ex.com hides its tracking forms on phone-sized screens; its own links open the tracking page with the number',
  doordash: 'DoorDash has no form that takes a DashLink number; the order page opens only from the number in its address, as the merchant\'s link and DoorDash\'s texts give it',
  guisnel: 'guisnel.com\'s "Suivre ma commande" opens a TRAPLUS screen that asks for a name and a password; no public page takes an order number',
  hipobuy: 'Hipobuy shows parcels only in the buyer\'s account; no public page takes the number',
  loggi: 'Loggi\'s tracker pages sit behind Cloudflare\'s check and render no form to an automated browser; its links open the parcel\'s own page',
  'honour-lane-shipping': 'CargoLane opens shipment details from the container number in its address. The corporate tracking page shows an empty tracking frame on phones.',
  hubologistics: 'hubologistics.com has no number field, only its quote and sign-in forms; its enquiry page opens an order only from the number in its address',
  'iran-post': 'post.ir and tracking.post.ir refuse many networks outside Iran; its tracker opens a parcel from the number in its address',
  kargoist: 'kargoist.com\'s tracking page asks for a code sent by text message, and its home page, whose form opened a parcel from the number, shows a maintenance notice',
  'last-one-mile-coop': 'the co-op\'s only tracking form is on y-track.jp and opens only with the co-op\'s form codes in its address; a waybill opens at that address',
  'liberia-post': 'Liberia\'s postal ministry has no tracker: its Mail Tracking page gives customer service numbers and sends senders to the destination post\'s tracker',
  liccardi: 'www.liccarditrasporti.com has no number field, and its tracker on my.liccarditrasporti.com answers automated browsers with a bot check; the tracker opens a parcel from the number in its address',
  'nim-express': 'nimexpress.com\'s tracking fields are a script widget and a form that asks for a confirmation code; its own header form opens the tracking page with the number',
  'nova-kargo': 'novakargo.com has no tracking form; its Web Postman tracker opens a parcel only from the number in its address',
  pasarex: 'tracking.pasarex.com has no number field and answers "Guía no encontrada" without one; a waybill opens only at its own address',
  pigeonship: 'pigeonship.com has no tracking form; an order opens only at its own address on admin.pigeonship.com, from the recipient\'s link',
  'post-one': 'postone.eu opens a parcel only from the number in its tracking address; its track page shows a sign-in form',
  'redbox-mv': 'redbox.mv/tracking shows no number field; it opens a parcel only from the number in its address',
  rivigo: 'Rivigo\'s public tracker is a hash route on zoom.rivigo.com whose other pages redirect to the staff sign-in; a consignment opens at its own address',
  'rsa-global': 'www.rsa.global has no tracking page, and rsa.global/tracking/detail answers 404',
  'saint-lucia-post': 'the Saint Lucia postal service\'s Track and Trace page shows no tracking form, and it has no other tracker',
  spaceship: 'ship.spaceshipapp.com has no public number field and answers /track/ without a number with its not-found page; a shipment opens only at its own address',
  'syrian-post': 'syrianpost.gov.sy\'s postal tracking page keeps its barcode field disabled under a "Coming soon" notice while it connects to the central postal system',
  torrestir: 'Torrestir hides its number field on phone-sized screens, in a collapsed menu; its Track & Trace button opens the tracker with the number',
  'travel-express': 'the portal\'s tracking number field sits in a visitor card that its own style sheet hides, and its track page asks visitors to sign in; a shipment opens at its own address',
  trumpcard: 'ace2.trumpcardinc.com has no number field and answers "No shipment found" without one; an airbill opens only at its own address',
  trusk: 'track.trusk.com has no search box; an order opens only at its own address',
  xpressen: 'track.xpressen.dk has no number field and answers that it cannot find the shipment without one; a shipment opens only at its own address',
  walmart: 'walmart.com\'s tracking page has no number field; it opens a parcel only from the number in its address, as the order\'s e-mails and page give it',
  yimidida: 'www.yimidida.com answers the search-page check with its cloud firewall\'s 405 block page; a waybill opens at its own address',
  andreani: 'www.andreani.com answers automated browsers with its firewall\'s block page on every page; a shipment opens at its own address',
  'yongcheng-international': 'Yongcheng has turned on its tracking platform\'s track hiding: zjycgj.ollogistic.com/tracking, where its site\'s form leads, tells every visitor the firm hides its tracks',
  'zes-express': 'zes-express.com has no number field; its tracker is a plain-HTTP page on a bare IP address, which the catalog does not link',
};

/** A CXT Xcelerator client portal opens on its sign-in form; its Quick Track button opens the guest tracker. */
const xceleratorQuickTrack = ['.MainBttnText:text-is("Quick Track")'];

/** The kuz.ch courier CRM opens on its sign-in form; its "Track Auftrag" button opens the Sendungsnummer pop-up. */
const kuzTrackAuftrag = ['text="Track Auftrag"'];

/**
 * Search pages that show their number field on phones only once controls are tapped: those
 * controls in turn, as Playwright selectors. The check taps the first one shown of each.
 */
export const searchFieldReveals: Partial<Record<CarrierId, readonly string[]>> = {
  '1strack-couriers': ['a[data-target="#login-modal"]'], // the top bar's Track Consignment pop-up; phones show only its icon
  'accurate-courier': xceleratorQuickTrack,
  'airways-courier-in': ['a.trackBtn'], // the header's track button; before it only the sign-in shows
  'alfa-transportes': ['button:has-text("Rastrear mercadoria")'], // the invoice-number pop-up
  'bluecare-express': ['button.navbar-toggler'], // the phone menu holds the tracking reference field
  'bluestreak-couriers': xceleratorQuickTrack,
  castores: ['.js-tools-label', '#tab-1'], // the header's tools menu, then its Rastrear form
  'courier-connection': xceleratorQuickTrack,
  crowley: ['#fcl'], // the FCL Cargo choice opens the booking, bill of lading and equipment number fields
  'cs-logistics': xceleratorQuickTrack,
  'douglas-express': xceleratorQuickTrack,
  eurodis: ['text="Tracking by EURODIS shipment number"'], // the collapsed tracking methods
  'eva-air-cargo': ['a[data-target="#QuickTrackingModal"]'], // the phone-only Quick Tracking link opens the air waybill pop-up
  kurierzentrale: kuzTrackAuftrag,
  'malaysia-airlines-cargo': ['button.edit-btn'], // phones show the Shipment ID summary; its Edit button opens the AWB field
  'mng-airlines-cargo': ['.track-center .query-button-mobile'], // the home page's Track Your Shipment card opens the air waybill fields
  moovin: ['a[href*="pais=CR"]'], // the country choice; Costa Rica and Honduras share the form
  'mx-56': ['a[href="/check_express.html"]'], // the phone home page's 物流追踪 tile opens the waybill box; desktops get it on the home page
  'now-courier-us': xceleratorQuickTrack,
  'pegasus-logistics': ['text="Click Tracking"'], // phones open on the sign-in; its Click Tracking link shows the guest tracker
  primewell: ['.burger'], // the menu holds the tracker's voucher box; the page shows only a picture
  quehenberger: ['a[href="#trackingModal"]'], // the footer's Sendungsverfolgung button opens the tracking pop-up; phones hide the header's
  'quick-courier-pa': xceleratorQuickTrack,
  'rds-delivery': xceleratorQuickTrack,
  'ross-express': ['button:has-text("Ross Pro Number")'], // each kind of number is a collapsed section
  'saetta-verde': ['#ContentArea_divInformation button'], // the Monitorare incarichi button opens the order-tracking pop-up
  'savino-del-bene': ['a[href="#popuptraking"]'], // the phone bottom bar's Tracking button opens the Fast Tracking pop-up
  'tap-cargo': ['#onetrust-accept-btn-handler', '[id$="-trigger-e-tracking"]'], // the cookie notice, then the home page's e-Tracking tab
  'tce-courier': ['button.navbar-toggler'], // the phone menu holds the AWB field
  veloblitz: kuzTrackAuftrag,
  'velokurier-st-gallen': kuzTrackAuftrag,
  xgs: ['a.track-shipment-activator:has-text("Track a Shipment")'], // the tracking-number pop-up
  zerodistanze: ['a[href="#Tracking"]'], // the header's "Rintraccia la tua spedizione" pop-up
  zimpost: ['button:has-text("Track")'], // the home page's tracker overlay
  zsda56: ['a[href="search_post.php"]'], // the phone home page's 快递追踪 tile opens the parcel box; desktops get it on the home page
};

/**
 * Search pages the weekly check cannot open, and why. Each was seen working in a regular browser,
 * except the sites the catalog opens because their tracker answers plain HTTP only.
 */
export const uncheckedSearchPages: Partial<Record<CarrierId, string>> = {
  'aaa-cooper': 'www.aaacooper.com refuses connections from many networks; an archived copy of the home page shows its Action Trac number field',
  aaf: 'the order-tracking box on www.szaaf.com opens from a search icon in its header, which phone-size screens hide; the desktop page shows it',
  aaiex: 'www.aaiex.com draws its tracking-number box only after loading a 15 MB script, longer than the check waits for a page',
  'act-argos': 'the waybill field on www.argoscom.gr has the id Password, which the check reads as a sign-in field',
  'air-france-klm-cargo': 'www.afklcargo.com sits behind Akamai, which resets scripted connections or sends them to the myCargo home page; a regular browser gets the single-search page with its number field',
  'algerie-poste': 'www.ems.dz answers only Algerian networks; an archived copy shows its tracking code field',
  'aloha-freight': 'the Quick Shipment Search names its field keyword, which the check reads as a site search',
  'ams-egroup': 'the Track & Trace page has no field; its Track Shipment button opens the tracker, which answers plain HTTP only, on port 8084',
  'asyad-express': 'www.asyadexpress.om answers only Omani networks; an archived copy of the page shows its tracking number field',
  'ativa-logistica': 'the home page\'s SSW form, which asks for a CPF or CNPJ rather than a number, opens from its RASTREAMENTO tab, so the check finds no field on load',
  'atlas-shippers': 'tracker.atlasshippers.com sends phone-sized screens to a notice about its mobile app; the desktop page has its invoice number field',
  auexpress: 'the Tracking No. box on www.auexpress.com/tracking shows only on desktop-size screens, which the phone-size check does not use',
  azerpost: 'www.azerpost.az does not answer connections from the United States; to European networks it shows its item-number field',
  belpost: 'belpost.by\'s tracking page renders without its number field on the weekly check\'s network; European and American networks get the field',
  'best-express-kh': 'kh.best-inc.com\'s tracker renders only its cookie notice in automated browsers; its address takes the number in bills',
  'best-express-my': 'www.best-inc.my sends phone-sized screens to a tracking page with no waybill field; the desktop page has it',
  'best-express-sg': 'www.best-inc.sg\'s tracker renders only its cookie notice in automated browsers; its address takes the number in bills',
  'best-express-th': 'www.best-inc.co.th\'s tracker renders only its cookie notice in automated browsers; its address takes the number in bills',
  'best-express-vn': 'www.best-inc.vn sends phone-sized screens to a tracking page that renders blank in automated browsers; the desktop page has the waybill field',
  btd: 'www.btdair.com has no number field; its tracker answers plain HTTP only, on a bare IP address, which the catalog does not link',
  buslog: 'the tracking page shows its number field only after one of its options (Encomenda, Nota Fiscal or Destinatário) is chosen',
  'cargo-expreso': 'cargoexpreso.com does not answer connections from European and American networks; to a Guatemalan network it shows its waybill number field',
  chuanbaoda: 'www.ship-deliver.com serves phone browsers a mobile home page without its tracking box; the desktop home page has its tracking number field',
  'chunghwa-post': 'the tracker draws its form only when its menu template loads before its site map, a race a fresh browser often loses; its Track & Trace menu then opens the form',
  'citymail-pk': 'my.citymail.com.pk warns clients it takes for scripts of legal action, so no automated browser opens it; a regular browser shows its consignment number field',
  'cope-sensitive-freight': 'www.cope.com.au keeps its consignment number field in a hidden pop-up that its "Consignment Tracking" link opens, so the check finds no field on load',
  'cordelia-shipping': 'the BL or container number field on cordelialine.com stays hidden until its "TRACK SHIPMENT" button opens it',
  'correos-cuba': 'www.correos.cu answers only Cuban networks; an archived copy shows its tracking code field',
  cupost: 'www.cupost.co.kr does not answer connections from European and American networks; to a Korean network it shows its waybill number field',
  'custom-companies': 'the Shipment ID box sits in the desktop banner of www.customco.com, which the phone-size check does not show',
  'daylight-transport': 'the Track PRO # field sits in the desktop header of dylt.com, which the phone-size check does not show',
  dellin: 'the tracker answers automated browsers with a Qrator check (HTTP 401); in a regular browser it shows its order-number field',
  deprisa: 'www.deprisa.com answers 403 to networks outside Colombia, the United States, Spain and Argentina; its tracker at /es/rastrea has the number field and checks reCAPTCHA',
  'designer-transport': 'the tracker names its field search, which the check reads as a site search',
  'dpd-by': 'mydpd.dpd.by does not answer connections from the United States; to European networks it shows its order number field',
  'dpd-ru': 'mydpd.dpd.kz does not answer connections from the United States; to European networks it shows its order number field',
  dpdex: 'the number box on client.duopudaexpress.com shows only on desktop-size screens, which the phone-size check does not use',
  dtdc: 'www.dtdc.com refuses connections from many networks outside India; an archived phone-size copy shows its number field',
  'emirates-courier-express': 'the tracking field carries the aria-label "Recipient\'s username", left from a page template, which the check reads as a sign-in field',
  'emirates-post': 'emiratespost.ae answers 403 to many networks outside the UAE; an archived copy shows its number field',
  'esbjerg-gods': 'esbjerg-gods.dk keeps its number fields in a hidden panel that its "Track and Trace" button opens, so the check finds no field on load',
  'etihad-cargo': 'www.etihadcargo.com sits behind Akamai, which refuses scripted connections; a regular browser gets the Track Shipment page with its waybill field',
  ezship: 'the tracker shows its shipment-number field only after its 寄件編號 option is clicked',
  'f2-logistics': 'the Track and Trace page has no field; it links the tracker, which answers plain HTTP only, on port 8088',
  'fare-rata': 'espace-client.farerata.pf is a Flutter app that draws its form on a canvas, with no field in the page until one is tapped',
  'fastship-th': 'the tracker names its field search, which the check reads as a site search',
  'fiege-netherlands': 'websped-netherlands.fiege.com answers the United States with a firewall\'s block page; to European networks it shows its search field',
  'first-delivery-tn': 'www.firstdeliverygroup.com answers only Tunisian networks; an archived copy shows its waybill number field',
  flyking: 'www.flyking.in answers only Indian networks; to an Indian network it shows its C\'Note number field',
  fragilepak: 'the Expecting a Delivery page has no field; its "Track Delivery" link opens the tracker on tracking.agentgrid.net, which does not answer European networks',
  'ftd-nz': 'the FTD number field on www.ftd.nz/query/ shows only on desktop-size screens, which the phone-size check does not use',
  gcx: 'info.gcx.co.il, the tracker framed on the page, does not answer connections from outside Israel; an archived copy shows its HAWB number field',
  golucky: 'the number box on www.goluckyvip.com/shipment.html stays folded until its query panel is clicked, so the check finds no field on load',
  'grand-slam-express': 'the AWB field on www.grandslamexpress.in/Web/Track is hidden on phone-sized screens, which the check uses; the desktop page shows it',
  'hi-trans': 'www.hi-trans.com.au challenges automated browsers; in a regular browser its home page has the consignment number field',
  'high-energy-transport': 'the DispatchTrack page draws its order number field inside a frame, so the page itself holds no field',
  hlyex: 'the waybill box on www.hlyex.com/#/logistics shrinks to no width on phone-sized screens, which the check uses; the desktop page shows it',
  'hot-shot-final-mile': 'hotshotfinalmile.com has no number field; it sends customers to the RapidShip portal of their market, each with its own guest tracker',
  'hr-parcel': 'the tracker names its field q, which the check reads as a site search',
  inntralog: 'the tracking page shows its number field only after its Sendungsnummer or Belegnummer option is chosen',
  'inter-global-kargo': 'the Takip No field on www.globalkargo.com shows only on desktop-size screens, which the phone-size check does not use',
  'intime-bg': 'intime.bg keeps its shipment-number fields in its header search panel and phone menu, both closed on load, so the check finds no field',
  'israel-post': 'israelpost.co.il answers 403 to many networks outside Israel; an archived copy shows its item-number field',
  jcex: 'track.jcex.com\'s CDN refuses connections from Europe, the Americas and most of Asia; reached through the origin server behind it, the page shows its number box',
  'jinjiang-shipping': 'the tracking page has no field; its B/L No. links open the tracker on ejj.jjshipping.cn, which does not answer European networks',
  'jordan-post': '212.35.69.84 answers only Jordanian networks; to a Jordanian network it shows its item code form',
  'jiaying-express': 'the tracker answers plain HTTP only, on a bare IP address, which the catalog does not link; the help page links to it',
  'kenya-airways-cargo': 'cargotrack.kenya-airways.com is a Flutter app that draws its form on a canvas, with no field in the page until one is tapped',
  'kiwi-express': 'www.kiwiexpress.co.nz keeps its tracking fields in a pop-up and a closed tab panel, so the check finds no field on load',
  'kyrgyz-post': 'post.kg answers only Kyrgyz networks; to a Kyrgyz network it shows its track number field',
  'la-huo-express': 'the waybill box on www.lahuoex.com is an editable area with no name, placeholder or role, which the check does not count as a field',
  'la-poste-tunisienne': 'www.poste.tn does not answer connections from outside Tunisia; an archived copy of its home page shows the item-number field',
  'lm-parcel': 'the number box on www.lmparcel.com/search shows only on desktop-size screens, which the phone-size check does not use',
  'mailplus-au': 'the tracker names its field search, which the check reads as a site search',
  maxzeego: 'the Track Order box on maxzeego.com stays hidden until its "Track Order" button opens it',
  'midland-transport': 'the tracking-number field sits in the desktop navigation bar of the tracker, which the phone-size check does not show',
  'mobel-services': 'the Reference field on tracking.mobelservices.com shows only on desktop-size screens, which the phone-size check does not use',
  'nasco-express': 'the tracker names its waybill field s, which the check reads as a site search',
  'nepal-post': 'pits.gpo.gov.np does not answer connections from outside Nepal; to a Nepali network it shows its item-number field',
  'ocean-network-express': 'the tracker\'s field asks to "Search by BL No. or Booking No.", which the check reads as a site search',
  'olva-courier': 'the tracker names its field q, which the check reads as a site search',
  'ozon-logistics': 'tracking.ozon.ru answers automated browsers with a bot check; in a regular browser it shows the tracking number field',
  'paket-cl': 'track.paket.cl is a Flutter app that draws its form on a canvas, with no field in the page until one is tapped',
  pakettipiste: 'pakettipisteseuranta.r2web.fi does not answer connections from the United States; to European networks it shows its tracking number field',
  paperfly: 'the tracker names its field q, which the check reads as a site search',
  'pavan-courier': 'pavancourierservice.com refuses connections from the United States and France; to Indian and German networks it shows its tracking number field',
  paxel: 'paxel.co answers automated browsers with a Cloudflare block (HTTP 403); in a regular browser its page script fills and submits the AWB field',
  'pink-post': 'trackawb.izzygo.ro does not answer connections from the United States; to European networks it shows its AWB field',
  'polaris-transport': 'polaristransport.com does not answer from many networks; its trace page has the PRO number field',
  'pony-express': 'www.ponyexpress.ru answers 403 to many networks outside Russia; an archived copy shows its waybill field',
  postaplus: 'postaplus.com draws its tracking form late in a script app, after the automated check gives up',
  'regional-container-lines': 'eservice.rclgroup.com shows its BL, booking and container number field only after a Cloudflare Turnstile check, which automated browsers do not pass',
  'runner-express': 'the tracker names its field keywords, which the check reads as a site search',
  'samoa-post': 'the item-number field sits in a ptt.ptc.post frame lower on the home page, which Chromium does not lay out at phone size; the headless shell counts it',
  'samudera-shipping-line': 'ssl-cts.samudera.id shows its bill of lading and container number fields only once a search type is chosen from its list',
  'seino-super-express': 'the inquiry page shows its waybill fields only after one of its two inquiry methods is chosen',
  'sengi-express': 'portal.sengiexpress.com shows its waybill box only on desktop-size screens, which the phone-size check does not use',
  shippify: 'www.shippify.co keeps its tracking ID field in a hidden pop-up that its "Rastreie seu pedido" link opens, so the check finds no field on load',
  'shunbang-express': 'www.shunbang.vip has no number field; it links trackers that answer plain HTTP only',
  'skyworld-air-cargo': 'the AWB boxes on www.skyworldaircargo.com show only on desktop-size screens, which the phone-size check does not use',
  slgtrax: 'sonic.pk drops connections from the weekly check\'s network and some others; to European and other American networks it shows its tracking number field',
  'smartpost-genova': 'the tracker names its field search, which the check reads as a site search',
  'sofex-post': 'sofexpost.md keeps its tracking box in a hidden pop-up that its "Verifică statutul coletului" button opens, so the check finds no field on load',
  'span-alaska': 'portal.spanalaska.com answers its tracker\'s address with HTTP 403, though the page then shows the Pro# field',
  'spee-dee': 'the tracking form is a frame from packages.speedeedelivery.com, which drops connections from many networks',
  'superb-express': 'superb-express.com sends phone-sized screens to its plain-HTTP mobile site, which has no tracking field; the desktop home page has the waybill box',
  'surat-kargo': 'www.suratkargo.com.tr answers a Cloudflare block to many networks outside Turkey; an archived copy shows its number field',
  't-cat': 'www.t-cat.com.tw answers only Taiwanese networks; to a Taiwanese network it shows its waybill number fields',
  'tanto-intim-line': 'www.tantonet.com keeps its container field in a hidden pop-up that its "Tracking" menu link opens, so the check finds no field on load',
  tdn: 'www.tdn.es answers the United States with HTTP 503, and automated browsers often with its firewall\'s notice; Spanish and German networks get its shipment number field',
  'thailand-post': 'some of the tracker\'s servers stall on its script bundles, so the form often stays empty past the render window',
  'the-human-express': 'the tracking field on thehuman.express/trackings shows only on desktop-size screens, which the phone-size check does not use',
  tolos: 'the tracking field carries the aria-label "Recipient\'s username", left from a page template, which the check reads as a sign-in field',
  'topex-logistics': 'www.topex.group has no number field; its tracker answers plain HTTP only, which the catalog does not link',
  toplink: 'the tracking page frames its tracker from a plain-HTTP bare IP address, which browsers block on the HTTPS page; its 查询轨迹 link opens the tracker',
  topyou: 'the number box on track.szty56.com shows only on desktop-size screens, which the phone-size check does not use',
  toyou: 'the home page\'s Track a parcel box enables its order number field once a retailer is chosen; the tracking page shows "not found" without a number',
  'total-express': 'totalconecta.totalexpress.com.br answers many networks with an Akamai Access Denied page; to the networks it lets through it shows its number field',
  'trans-express-lk': 'tracking.transexpress.lk shows its waybill field only after its DOMESTIC or COD tab is chosen, so the check finds no field on load',
  'trans-o-flex': 'www.trans-o-flex.com answers the burst of script requests its tracking app makes with HTTP 429, so the form often stays empty past the render window',
  'transport-rdl': 'transportrdl.com does not answer the weekly check\'s runners in time, not even a plain request; to other networks it shows its tracking number field',
  treggo: 'the tracking field is named email, which the check reads as a sign-in field',
  'usend-chile': 'the Número de envío field on usend.cl shows only on desktop-size screens, which the phone-size check does not use',
  'velocity-express-in': 'the AWB field on velexp.com/home-tracking shows only on desktop-size screens, which the phone-size check does not use',
  'vip-posta': 'the number field has the id inputEmail3, left from a page template, which the check reads as a sign-in field',
  'vt-freight-express': 'www.vtfe.com.au keeps its consignment field in a pop-up that its "TRACK & TRACE" link opens, and in a header bar that phone-size screens hide',
  'walkers-transport': 'tracking.walkers-transport.co.uk does not answer connections from the United States; to British and German networks it shows its job number field',
  'ward-trucking': 'wardtlctools.com refuses connections from many networks; an archived copy shows its PRO number fields',
  webrinq: 'the tracker names its field q, which the check reads as a site search',
  'wedo-scm': 'www.wedoexpress.com sends phone-sized screens to its mobile site, m.wedoexpress.com, which has no tracking field; the desktop tracking page has the waybill box',
  wiio: 'wiio.com has no number field; its tracker answers plain HTTP only, which the catalog does not link',
  xingyunyi: 'the tracking number field on www.xingyunyi.com/tracking shows only on desktop-size screens, which the phone-size check does not use',
  'yamato-america': 'the phone page names its number field s and asks for "No.", which the check reads as a site search; the desktop page asks for a tracking number',
  'yc-delivery': 'www.e1.yc-otodoke.com answers 403 or 503 to many networks outside Japan; an archived copy shows its inquiry-number fields',
  yunwujie: 'www.yunwuj.com answers its tracking page\'s address with HTTP 404, though the page then shows the number field',
  ziegler: 'the Easytrack page opens on its sign-in form; its tracking number field shows once its "Tracking number" choice is clicked',
  zistone: 'the tracking page frames its tracker from a plain-HTTP bare IP address, which browsers block on the HTTPS page; its 打开完整查件页面 button opens the tracker',
};
