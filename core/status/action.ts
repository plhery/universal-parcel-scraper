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
  // Correios, and its English as ParcelsApp and 17TRACK relay it.
  [/^necessidade de informar (?:o )?cpf\/cnpj do destinatario$/, 'tax_id'],
  [/^need to inform (?:the )?recipient'?s cpf\/cnpj$/, 'tax_id'],
  // Correios, for the import's taxes and its own handling fee ("despacho postal"), and for what customs asks after its inspection.
  [/^importacao autorizada pela autoridade competente - aguardando pagamento$/, 'duties'],
  [/^(?:liberado sem tributacao\. )?aguardando pagamento do despacho postal(?: ate \d{2}\/\d{2}\/\d{4})?$/, 'duties'],
  [/^necessidade de apresentar documentacao ou complementar informacao$/, 'documents'],
  // UPS B5, 7F and OQ, as relayed.
  [/^importer's consumer or business identification number is required for clearance\. awaiting information from the customer$/, 'tax_id'],
  [/^duties or taxes are due on this package$/, 'duties'],
  [/^your package is being held until duties and taxes are paid(?:\. awaiting customer action)?$/, 'duties'],
  // La Poste's customs release that leaves the duties and taxes to the recipient, paid online or at
  // the door (`DO2` under `AARTAXDOU`).
  [/^les formalites d'importation de votre (?:envoi|colis) sont terminees et il sera livre contre paiement de droits et taxes de douane$/, 'duties'],
  [/^the import procedures for your shipment are complete and it will be delivered upon payment of customs duties and taxes$/, 'duties'],
  // Royal Mail, USPS and MaltaPost, for an item they hold until its addressee pays.
  [/^held as customs fee to pay$/, 'duties'],
  [/^payment of charges - item being held, addressee being notified$/, 'duties'],
  [/^item held at inbound mail sorting centre\. awaiting payment of charges\. unsuccessful attempt-recipient notified$/, 'duties'],
  // Posti, whose recipient clears a parcel through customs and pays its handling fee, the ask and its reminder.
  [/^declare the item and pay posti's handling fee within \d{1,2} days of arrival$/, 'duties'],
  [/^remember to clear customs and pay posti's processing fee\. if some of the customs information is still missing from customs, customs clearance will only be possible after it is completed\. the shipment will be released from the warehouse once customs clearance has been completed$/, 'duties'],
  // Kazpost's code for the payment customs waits for, which its page has no wording for.
  [/^paymentrequired$/, 'duties'],
  // DHL eCommerce, which sends the recipient the ways to pay.
  [/^duty\/tax assessed for package, awaiting payment\. please check your email for payment options$/, 'duties'],
  // Omniva's payment requests for a customs declaration.
  [/^a notification of additional payment for customs declaration has been sent$/, 'duties'],
  [/^reminder of additional payment for a customs declaration$/, 'duties'],
  [/^shipment customs payment req reminder$/, 'duties'],
  // China Post's import customs abroad approving the item with its taxes or duties to pay, in Chinese and in
  // the English it is shown in.
  [/^(?:境外进口海关批准，)?需支付税款和\/或关税$/u, 'duties'],
  [/^(?:approved by import customs abroad, )?taxes or duties to pay$/, 'duties'],
  // DHL Express, holding a shipment until its duties and taxes are paid, in the English every language of its feed is read in.
  [/^on hold awaiting for payment of shipment related fees$/, 'duties'],
  // AliExpress, for import customs abroad, and the same step as its delivery partner words it.
  [/^import customs clearance delay\. ?customs duties payment requested$/, 'duties'],
  [/^customs taxation\. ?please pay the tax follow the guidance provided by customs agent$/, 'duties'],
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

/** What a scan's wording asks the recipient to do, or undefined when it asks nothing explicitly. */
export function recipientAction(text: string | null | undefined): RecipientAction | undefined {
  if (!text) return undefined;
  const value = text.normalize('NFD').replace(/\p{M}/gu, '').toLocaleLowerCase('en-US')
    .replace(/[’‘`]/g, "'").replace(/\s+/g, ' ').trim().replace(/[.!]+$/, '');
  return WORDINGS.find(([wording]) => wording.test(value))?.[1];
}
