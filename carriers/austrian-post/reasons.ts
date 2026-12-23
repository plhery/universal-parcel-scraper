import type { Stage } from '../../generated/catalog.js';

/**
 * Austrian Post's own list of its events (README): the reason a scan carries, and the German words the list gives it.
 * The reason speaks for a scan whose words are vaguer than it: the page words a second failed round "Sendung in
 * Zustellung", and every return "Rücksendung".
 */
const LISTED: ReadonlyArray<readonly [stage: Stage, reasons: string, wordings: readonly string[]]> = [
  ['registered', 'SE IMI AVS 1070 2075 AA AG KA KN KS KW PF', [
    'elektronische auftragsdaten wurden vom versender übermittelt', 'elektronische auftragsdaten wurden vom versender storniert',
    // The collection at the sender, ordered, cancelled or missed: the post does not have the parcel yet.
    'sendung avisiert', 'abholauftrag eingegangen', 'abholauftrag storniert', 'abholhindernis']],
  ['accepted', 'AAO AAQ AO AP AQS LA PT RA VB AI DPA SHP AE 1012 2043 2074 2076', [
    'sendung zum transport erhalten', 'sendungsannahme durchgeführt', 'sendungsannahme an allespost-adresse', 'sendungsannahme im ausland',
    'sendungsannahme durch zusteller', 'sendung in abholstation eingelegt', 'sendung in versandstation eingelegt', 'abholauftrag durchgeführt',
    'sendung von zusteller*in im ausland angenommen', 'sendung in filiale/shop im ausland angenommen', 'postaufgabe']],
  ['in_transit', 'BU DD DS DZ IV SW VT WC WZ LE AMU R23 XA SIU WL PL UML NG NH MAV AB ET SN SH TG KG FL FLP FT HG OS OV OW OX TV HSU EXC CR CF '
    + '1071 1072 1073 1074 1075 1077 1078 1079 1080 1081 1082 1083 1084 1090 1611 1612 1613 2046 2051 2052 2058 2060 2061 2067 2068 5001030 5001305 5001306', [
    'sendung in verteilung', 'sendung im postlager eingelangt', 'sendung am flughafen übergeben', 'sendung am zielflughafen angekommen',
    'sendung ins zielland weitergeleitet', 'sendung ist unterwegs', 'sendung wurde weitergeleitet', 'sendung an das postlager weitergeleitet',
    'sendung wurde umgeleitet', 'sendung wird nachgesendet', 'mangelhafte verpackung ausgebessert',
    // The page counts these among its delays: the parcel goes on.
    'unvorhergesehenes zustellhindernis', 'verzögerung wegen zustellhindernis', 'verzögerung wegen fehlverteilung',
    'verzögerung wegen fehlleitung von unserem partner', 'verzögerung wegen lokalem feiertag',
    'sendung nach zoll-/ sicherheitskontrolle freigegeben', 'zollanmeldung abgeschlossen', 'sendung zollfrei abgefertigt', 'sendung verzollt',
    'sendung verlässt österreich', 'sendung im zielland angekommen', 'sendung zum auslandstransport übergeben',
    'sendung am internationalen transport', 'sendung ins ausland weitergeleitet', 'sendung von postbetreiber zielland übernommen',
    'sendung in bearbeitung zielland', 'sendung in österreich angekommen', 'im zustellprozess', 'sendung auf dem weg zur post',
    'sendung in post-geschäftsstelle eingelangt', 'übergabe an zustellpartner', 'übergabe an kooperationspartner',
    'sendung für definierten service angenommen', 'sendung vom frächter zum transport erhalten', 'sendung vom frächter angenommen',
    'sendung vom frächter in beladungsplan zugewiesen', 'sendung vom frächter nicht verladen', 'sendung vom frächter an frächter übergeben',
    'ankunft der sendung am dock oder gate', 'sendung in ziel-transporteinrichtung angekommen']],
  ['customs', 'CA AL ALZ EL ELE FFC FFCNA EXA CE CFD CG CH CI CK CL CLA CLAM CLAS CLPD CLTA CLW CN CO COT CP CQ CSI CU CVNP CZ '
    + '1566 1601 1602 1603 1604 1605 1607 1610 1616 2047', [
    'sendung im zollanmeldungsprozess', 'sendung im zollstellungsprozess', 'lagerausgang zur zollanmeldung/bearbeitung',
    'lagerausgang zur verzollung/bearbeitung', 'sendung bei zoll-/ sicherheitskontrolle', 'sendung an zoll übergeben',
    'dem zoll zur selbstverzollung übergeben', 'sendung vom zoll ohne angabe von gründen zurückgehalten',
    'zollanmeldungshindernis - rückmeldung vom empfänger mit annahmeverweigerung', 'verzögerung der zollanmeldung',
    'verzögerung bei zollstellung', 'verzögerung wegen fehlender zollpapiere/rechnung', 'sonstiges zollstellungshindernis']],
  ['ready_for_pickup', 'DO HD HS OH UH NB OB 2007 2039 2069 5001317', [
    'sendung abholbereit', 'sendung in post-geschäftsstelle abholbereit', 'sendung im depot abholbereit', 'sendung in wunsch-postfiliale eingelangt',
    'sendung in post-geschäftsstelle (postfach)', 'sendung noch nicht abgeholt', 'sendung in abholstation eingelangt',
    'sendung in post-empfangsbox eingelangt', 'in post-empfangsbox eingelegt', 'in post-abholwand eingelegt', 'hinterlegt']],
  ['failed_attempt', 'BH BN HB NZ ND OC SF EV FG FU 2055 2065 2085', [
    'empfänger nicht angetroffen - benachrichtigt', 'empfänger nicht angetroffen - brieflich benachrichtigt', 'sendung wird nochmals zugestellt',
    'zweiter zustellversuch erfolglos', 'zustellhindernis – nochmaliger zustellversuch', 'sendung konnte nicht zugestellt werden',
    'firma (vorübergehend) geschlossen', 'empfänger im urlaub', 'erfolgloser zustellversuch',
    'erfolgloser zustellversuch – empfänger benachrichtigt']],
  ['exception', 'AC AH AM AN AV AW AX XAV KAN 1621 5001053 BC FA EU XEU XFA 1622 1623 BF BFM BS BUE NV TD NN NR NS GF GG IF XNB 1624 '
    + 'CAC CAF CAH CAM CAN CAV CAW CAX CEU CEV CFA CFU CGG CIF CNK CNN CNR CNU COS CSH CST CTG ZVE EDA EXD CJ CM CS IP 1606 1609 FB', [
    'annahme verweigert', 'annahme verweigert - lieferung zu spät', 'annahme verweigert - beschädigt', 'annahme verweigert - teillieferung',
    'annahme verweigert - nachnahme falsch', 'annahme verweigert - ansprechpartner fehlt', 'annahme verweigert - nicht bestellt',
    'keine annahme aufgrund beschädigung', 'verweigert', 'anschriftsproblem', 'empfängeradresse ungenügend', 'empfänger unbekannt/verzogen',
    'verzögerung - schadensprotokoll erstellt', 'verzögerung wegen beschädigung - inhaltsprüfung', 'paket wurde beschädigt übernommen',
    'verzögerung - verpackung ausgebessert', 'transitsendung – beschädigung festgestellt', 'nachnahmebetrag unklar',
    'verzögerung durch fehlende nachnahmedaten', 'verzögerung - nicht systemkonform', 'verzögerung durch mangelhafte angaben/papiere',
    'keine rückmeldung vom empfänger', 'sendung in klärung', 'zur klärung an post-geschäftsstelle', 'verzögerung – sendung in klärung',
    'verzögerung wegen verbotenem inhalt', 'verzögerung bei zollstellung wegen einfuhrverbot im bestimmungsland',
    'einfuhrverbot-absender verständigt', 'einfuhrverbot im bestimmungsland', 'sendung unvollständig',
    // The post took a parcel back after handing it over: that delivery no longer stands.
    'rücknahme nach ausfolgung']],
  ['delivered', 'BK HH SA SV SZD VU ZA ZAW ZB ZE ZK ZM ZN ZP ZPB ZS ZU ZV ZW ZY 2008 2009 2010 2011 2017 2022 2024 2029 2036 2056 2059 2066 2070 2071', [
    'sendung zugestellt', 'zugestellt', 'sendung im postkasten zugestellt', 'sendung zugestellt (digitalisierung)',
    'sendung zugestellt - vertrag unterschrieben', 'sendung an übernahmsberechtigten übergeben', 'sendung an ersatzabgabestelle zugestellt',
    'sendung an angestellten/kollegen übergeben', 'sendung an mitbewohner/in zugestellt', 'sendung an nachbarn/in zugestellt',
    'sendung an empfänger übergeben', 'sendung an postbevollmächtigten übergeben', 'an ersatzempfänger übergeben', 'in der filiale ausgefolgt',
    'sendung von abholstation abgeholt', 'sendung von post-empfangsbox abgeholt', 'aus post-empfangsbox entnommen',
    'aus post-abholwand entnommen']],
];

const BY_REASON: ReadonlyMap<string, Stage> = new Map(LISTED.flatMap(([stage, reasons]) => reasons.split(' ').map((reason) => [reason, stage] as const)));
const BY_WORDING: ReadonlyMap<string, Stage> = new Map(LISTED.flatMap(([stage, , wordings]) => wordings.map((wording) => [wording, stage] as const)));

/** The stage of a reason of Austrian Post's list. */
export const listedReason = (reason: string): Stage | undefined => BY_REASON.get(reason);

/** The stage of the list's words for an event, in lower case; a customs delay gives its reason after the words that name it. */
export function listedWording(wording: string): Stage | undefined {
  return BY_WORDING.get(wording) ?? (/^verzögerung (?:der zollanmeldung|bei zollstellung)\b/u.test(wording) ? 'customs' : undefined);
}

const RETURN_REASONS: ReadonlySet<string> = new Set(('AQ AR AU CX ER HR IR NBS RE RED RN RP RS RU RV SB 1076 1323 1327 1618 2012 2013 2014 '
  + '2015 2018 2028 2040 2086 2402 2403 2404 2409 2416 5001051 5001052 5001054 5001307 5001308 5001309 5001310 5001311 5001321 5001910 '
  + '5001930 5001980').split(' '));
const RETURN_WORDS = /^retour\b|\bsendung retour$|\b(?:rücksendung|rückgesendet|zurückgesandt|return to sender|geht zurück an)\b|^rückgabe der sendung an den absender$/iu;

/**
 * Whether a scan sends the parcel back: the list files every return under one type (RTS), before the parcel reaches its
 * sender, whose delivery the post words like any other.
 */
export const startsReturn = (code: string | null, reason: string, wording: string): boolean =>
  code === 'RTS' || RETURN_REASONS.has(reason) || RETURN_WORDS.test(wording);

/** Notices that move nothing: the parcel keeps its stage. */
export const NOTICES: ReadonlyMap<string, string> = new Map([
  ...['e-benachrichtigung versendet', 'e-benachrichtigung versendet (erinnerung)', 'zweite benachrichtigung zugestellt', 'sendung benachrichtigt', 'benachrichtigt']
    .map((words) => [words, 'A notice sent to the recipient, delivered or not, says nothing of the parcel: it keeps the stage the scans before it give.'] as const),
  ...['elektronische ankündigung fehlerhaft', 'elektronische ankündigung fehlerhaft (adressfehler)']
    .map((words) => [words, 'The notice to the recipient could not be sent, which does not move the parcel: it keeps the stage the scans before it give.'] as const),
  ...['nachnahmebetrag intern abgerechnet', 'nachnahmebetrag zur überweisung verarbeitet', 'kassiert', 'angewiesen', 'unterfrankierung paketmarke']
    .map((words) => [words, 'The money of a cash-on-delivery parcel or its postage: the parcel keeps the stage the scans before it give.'] as const),
  ...['ausfuhranmeldung übermittelt', 'austrittsbescheinigung', 'ausfuhranmeldung - dokumentenanforderung', 'ausfuhranmeldung - keine freigabe',
    'ausfuhranmeldung - kontrollankündigung', 'ausfuhranmeldung - freigabe']
    .map((words) => [words, "The sender's export declaration, not a scan of the parcel: it keeps the stage the scans before it give."] as const),
]);
