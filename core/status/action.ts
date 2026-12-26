/**
 * The customs wordings in which a carrier asks the recipient to act before the
 * parcel can move on: give their tax number, pay the import duties or taxes,
 * or send documents.
 *
 * What it is: a short list of whole wordings, each one a carrier's own, read
 * into `recipient_action` by `normalizeCarrierResult`. What it is not: a
 * keyword search. A wording that only mentions customs, a payment or a
 * document says nothing about who must act, so it sets nothing.
 */

/**
 * What a carrier asks the recipient to do: `tax_id` give their tax number, such as Brazil's
 * CPF or CNPJ, `duties` pay the import duties or taxes, `documents` send customs documents.
 */
export type RecipientAction = 'tax_id' | 'duties' | 'documents';

export const RECIPIENT_ACTIONS: readonly RecipientAction[] = ['tax_id', 'duties', 'documents'];

/** Each wording lowercased, without accents and final full stop. */
const WORDINGS: readonly (readonly [RegExp, RecipientAction])[] = [
  // Correios, and its English as 17TRACK relays it.
  [/^necessidade de informar (?:o )?cpf\/cnpj do destinatario$/, 'tax_id'],
  [/^need to inform (?:the )?recipient'?s cpf\/cnpj$/, 'tax_id'],
  // Correios, for the import's taxes and its own handling fee ("despacho postal"), and for what customs asks after its inspection.
  [/^importacao autorizada pela autoridade competente - aguardando pagamento$/, 'duties'],
  [/^(?:liberado sem tributacao\. )?aguardando pagamento do despacho postal(?: ate \d{2}\/\d{2}\/\d{4})?$/, 'duties'],
  [/^necessidade de apresentar documentacao ou complementar informacao$/, 'documents'],
  // UPS B5, EU, 7F and OQ, as relayed.
  [/^importer's consumer or business identification number is required for clearance\. awaiting information from the customer$/, 'tax_id'],
  [/^customs requires additional information or documents for clearance\. awaiting information from the customer$/, 'documents'],
  [/^duties or taxes are due on this package$/, 'duties'],
  [/^your package is being held until duties and taxes are paid(?:\. awaiting customer action)?$/, 'duties'],
  // La Poste's customs release that leaves the duties and taxes to the recipient, paid online or at
  // the door (`DO2` under `AARTAXDOU`).
  [/^les formalites d'importation de votre (?:envoi|colis) sont terminees et il sera livre contre paiement de droits et taxes de douane$/, 'duties'],
  [/^the import procedures for your shipment are complete and it will be delivered upon payment of customs duties and taxes$/, 'duties'],
  // Israel Post's release that asks for the taxes on the way to the addressee, and Morocco's, at the counter.
  [/^פריט ההותר ע["״]י מכס נדרש תשלום מיסים, בדרכו לנקודת המסירה לנמען$/u, 'duties'],
  [/^(?:envoi mis a disposition \()?envois mis a disposition, prevoir reglement taxes douanieres\)?$/, 'duties'],
  // DPD UK, for the tax number or the payment it holds a parcel for: the scan after it says the duties and taxes are paid.
  [/^the parcel is currently being held in customs awaiting tax id or duty payment from the receiver$/, 'duties'],
  // PostNL's request for the import's charges (1215), and ePost Global's words for the same code.
  [/^request for payment sent out$/, 'duties'],
  [/^duty &\/or tax fees requested$/, 'duties'],
  // PostNord, for the charges, and for papers it asks the recipient for, as Poste Italiane does.
  [/^import charge sent to recipient$/, 'duties'],
  [/^import documents are missing\. the recipient will be contacted$/, 'documents'],
  [/^da verifiche presso il centro di lavorazione internazionale la documentazione per lo svincolo risulta incompleta\. sara contattato il destinatario$/, 'documents'],
  // Česká pošta, which keeps an import in its warehouse and has asked the addressee what the goods are worth, as JCEX relays it.
  [/^communication with the addressee about the consignment being deposited in interim warehouse - asked to prove the value of the goods$/, 'documents'],
  // FedEx's clearance delay (CD), alone or after the status it details.
  [/^(?:clearance delay - import — )?shipment requires the importer's registration\/identification number for clearance(?:\. \(examples include [^)]*\))?$/, 'tax_id'],
  // Speedaf, for a customer who has not paid the tax.
  [/^(?:cause of problem【)?delayed payment of tax by customer】?$/, 'duties'],
  // Royal Mail, USPS and MaltaPost, for an item they hold until its addressee pays, and the postal union's French for it.
  [/^echec de tentative de livraison \(inb\)\. raison : paiement des frais\.? ?mesure : envoi garde, le destinataire a ete avise$/, 'duties'],
  [/^held as customs fee to pay$/, 'duties'],
  [/^payment of charges - item being held, addressee being notified$/, 'duties'],
  [/^item held at inbound mail sorting centre\. awaiting payment of charges\. unsuccessful attempt-recipient notified$/, 'duties'],
  // Posti, whose recipient clears a parcel through customs and pays its handling fee, the ask and its reminder.
  [/^declare the item and pay posti's handling fee within \d{1,2} days of arrival$/, 'duties'],
  [/^remember to clear customs and pay posti's processing fee\. if some of the customs information is still missing from customs, customs clearance will only be possible after it is completed\. the shipment will be released from the warehouse once customs clearance has been completed$/, 'duties'],
  // Kazpost's code for the payment customs waits for, which its page has no wording for, and the words results show for it.
  [/^(?:paymentrequired|customs payment required)$/, 'duties'],
  // DHL eCommerce, which sends the recipient the ways to pay.
  [/^duty\/tax assessed for package, awaiting payment\. please check your email for payment options$/, 'duties'],
  // Omniva's payment requests for a customs declaration.
  [/^a notification of additional payment for customs declaration has been sent$/, 'duties'],
  [/^reminder of additional payment for a customs declaration$/, 'duties'],
  [/^shipment customs payment req reminder$/, 'duties'],
  // China Post's import customs abroad holding the item until they are paid, or approving it with its taxes or duties
  // to pay, in Chinese and in the English it is shown in.
  [/^境外进口海关留存待验[（(]等待缴费[）)]$/u, 'duties'],
  [/^(?:境外进口海关批准，)?需支付税款和\/或关税$/u, 'duties'],
  [/^(?:approved by import customs abroad, )?taxes or duties to pay$/, 'duties'],
  // DHL Express, holding a shipment until its duties and taxes are paid, in the English every language of its feed is read in.
  [/^on hold awaiting for payment of shipment related fees$/, 'duties'],
  // AliExpress, for import customs abroad, and the same step as its delivery partner words it.
  [/^import customs clearance delay\. ?customs duties payment requested$/, 'duties'],
  [/^customs taxation\. ?please pay the tax follow the guidance provided by customs agent$/, 'duties'],
  // DHL in Germany, for an import it takes to the customs office near its recipient: the letter says where to clear it,
  // with its invoice, and after nine days it goes back.
  [/^die sendung wird dem fur den empfanger zustandigen zollamt ubergeben\. der empfanger kann die sendung, nach erhalt des benachrichtigungsschreibens\b.*$/, 'documents'],
  [/^die sendung wurde dem zoll ubergeben\. ein schreiben mit ihren zollinformationen ist auf dem weg zu ihnen(?:\..*)?$/, 'documents'],
  [/^(?:this|the) shipment will be handed over (?:the local customs office\. the consignee will be notified|to the customs office responsible for the recipient\. the recipient can collect)\b.*$/, 'documents'],
  [/^the (?:shipment|item) has been handed over to customs\. a letter with your customs information is on it'?s way to you(?:\..*)?$/, 'documents'],
  // SMSA Express, Saudi Post and BUFFALO.
  [/^shipment on hold at customs - waiting to complete payment to customs$/, 'duties'],
  [/^waiting for customs payment$/, 'duties'],
  [/^customs vat and duty can be paid now, please pay in time$/, 'duties'],
  // Saudi Post and SMSA Express.
  [/^waiting for shipment documents from the customer$/, 'documents'],
  [/^delivery on hold - waiting customs info\/invoice completion$/, 'documents'],
  // Aramex, for the duty and for the customer's identity papers, asked for and then refused.
  [/^the shipment is currently under customs clearance process and awaiting duty\\tax payment from the customer$/, 'duties'],
  [/^the shipment is currently with customs clearance and the customer's documents are required \(kyc\)$/, 'documents'],
  [/^customs clearance update: the id\/verification papers were unfortunately not accepted new valid kyc documents are required$/, 'documents'],
  // The destination post in Landmark Global's history: the parcel waits at its office for the addressee to pay.
  [/^retained at distribution office : awaiting payment - addressee contacted$/, 'duties'],
  // MailAmericas, for a parcel it holds until the buyer pays the import duties.
  [/^proceso demorado: retenido hasta pago de impuestos$/, 'duties'],
];

export function isRecipientAction(value: unknown): value is RecipientAction {
  return typeof value === 'string' && (RECIPIENT_ACTIONS as readonly string[]).includes(value);
}

/** A wording as the lists of whole wordings hold it: lowercased, without accents and final full stop. */
export function foldedWording(text: string): string {
  return text.normalize('NFD').replace(/\p{M}/gu, '').toLocaleLowerCase('en-US')
    .replace(/[’‘`]/g, "'").replace(/\s+/g, ' ').trim().replace(/[.!]+$/, '');
}

/** What a scan's wording asks the recipient to do, or undefined when it asks nothing explicitly. */
export function recipientAction(text: string | null | undefined): RecipientAction | undefined {
  if (!text) return undefined;
  const value = foldedWording(text);
  return WORDINGS.find(([wording]) => wording.test(value))?.[1];
}
