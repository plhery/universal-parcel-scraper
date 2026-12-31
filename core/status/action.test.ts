import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { recipientAction } from './action.js';

const CARRIERS = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../carriers');

describe('recipient actions', () => {
  it('reads the customs wordings that ask the recipient to act, in any case, accents and final stop', () => {
    expect(recipientAction('Necessidade de informar CPF/CNPJ do destinatário')).toBe('tax_id');
    expect(recipientAction('NECESSIDADE DE INFORMAR CPF/CNPJ DO DESTINATARIO.')).toBe('tax_id');
    expect(recipientAction('Need to inform recipient’s CPF/CNPJ')).toBe('tax_id');
    expect(recipientAction("Importer’s consumer or business Identification number is required for clearance. Awaiting information from the customer.")).toBe('tax_id');
    expect(recipientAction('Duties or taxes are due on this package.')).toBe('duties');
    expect(recipientAction('Your package is being held until duties and taxes are paid. Awaiting customer action.')).toBe('duties');
    expect(recipientAction('Waiting for customs payment')).toBe('duties');
    expect(recipientAction("Les formalités d’importation de votre envoi sont terminées et il sera livré contre paiement de droits et taxes de douane."))
      .toBe('duties');
    expect(recipientAction('境外进口海关批准，需支付税款和/或关税')).toBe('duties');
    expect(recipientAction('Approved by import customs abroad, taxes or duties to pay')).toBe('duties');
    for (const wording of [
      'Les formalités d’importation de votre colis sont terminées et il sera livré contre paiement de droits et taxes de douane.',
      'The import procedures for your shipment are complete and it will be delivered upon payment of customs duties and taxes.',
      'Importação autorizada pela autoridade competente - aguardando pagamento',
      'Aguardando pagamento do despacho postal até 01/10/2021', 'Liberado sem tributação. Aguardando pagamento do despacho postal',
      'Held as Customs fee to pay', 'Payment of charges - Item being held, addressee being notified',
      'Item held at inbound mail sorting centre. Awaiting payment of charges. Unsuccessful attempt-Recipient notified',
      'DUTY/TAX ASSESSED FOR PACKAGE, AWAITING PAYMENT. PLEASE CHECK YOUR EMAIL FOR PAYMENT OPTIONS.',
      "Declare the item and pay Posti's handling fee within 20 days of arrival.",
      "Remember to clear customs and pay Posti's processing fee. If some of the customs information is still missing from Customs, customs clearance will only be possible after it is completed. The shipment will be released from the warehouse once customs clearance has been completed.",
      'PaymentRequired', 'Customs payment required', 'פריט ההותר ע"י מכס נדרש תשלום מיסים, בדרכו לנקודת המסירה לנמען.',
      'Envoi mis à disposition (Envois mis à disposition, prévoir règlement taxes douanières)',
      'The parcel is currently being held in customs awaiting tax ID or duty payment from the receiver',
      'Request for payment sent out', 'Duty &/or Tax fees requested', 'Import Charge sent to recipient.',
      'Cause of problem【Delayed payment of tax by customer】', '境外进口海关留存待验(等待缴费)',
      'Echec de tentative de livraison (Inb). Raison : Paiement des fraisMesure : Envoi gardé, le destinataire a été avisé',
      'Echec de tentative de livraison (Inb). Raison : Paiement des frais. Mesure : Envoi gardé, le destinataire a été avisé',
    ]) expect(recipientAction(wording), wording).toBe('duties');
    expect(recipientAction('Necessidade de apresentar documentação ou complementar informação')).toBe('documents');
    for (const wording of [
      'Customs requires additional information or documents for clearance. Awaiting information from the customer.',
      'Import documents are missing. The recipient will be contacted.',
      'Communication with the addressee about the consignment being deposited in interim warehouse - asked to prove the value of the goods.',
      'da verifiche presso il Centro di lavorazione Internazionale la documentazione per lo svincolo risulta incompleta. Sarà contattato il destinatario',
    ]) expect(recipientAction(wording), wording).toBe('documents');
    expect(recipientAction("Clearance delay - Import — Shipment requires the importer's registration/identification number for clearance. (Examples include EIN, SSN, VAT, GST, RFC, RUT, RUC, NIT, CUIT, RIF, etc.)"))
      .toBe('tax_id');
    expect(recipientAction('需支付税款和/或关税')).toBe('duties');
    expect(recipientAction('Taxes or duties to pay')).toBe('duties');
    expect(recipientAction('On hold awaiting for payment of shipment related fees')).toBe('duties');
    expect(recipientAction('Import customs clearance delay.Customs duties payment requested')).toBe('duties');
    expect(recipientAction('Customs taxation.Please pay the tax follow the guidance provided by customs agent')).toBe('duties');
    expect(recipientAction('Waiting for shipment documents from the customer')).toBe('documents');
    expect(recipientAction('The shipment is currently under customs clearance process and awaiting duty\\tax payment from the customer')).toBe('duties');
    expect(recipientAction('Retained at distribution office : awaiting payment - addressee contacted')).toBe('duties');
    expect(recipientAction('Proceso demorado: Retenido hasta pago de impuestos')).toBe('duties');
  });

  it('reads the customs office DHL takes an import to, whose letter asks for its papers', () => {
    for (const wording of [
      'Die Sendung wird dem für den Empfänger zuständigen Zollamt übergeben. Der Empfänger kann die Sendung, nach Erhalt des Benachrichtigungsschreibens der Deutschen Post über den Eingang einer zollpflichtigen Sendung, beim Zoll abholen. Weitere Infos: www.zoll.de Suchbegriff: Postverzollung',
      'Die Sendung wurde dem Zoll übergeben. Ein Schreiben mit Ihren Zollinformationen ist auf dem Weg zu Ihnen. Weitere Informationen rund um die Verzollung finden Sie hier.',
      'This shipment will be handed over the local Customs Office. The consignee will be notified by DHL- Deutsche Post in writing with instructions how, and where, the shipment can be collected.',
      'The shipment will be handed over to the customs office responsible for the recipient. The recipient can collect the shipment from there once he has received notification from customs.',
      "The shipment has been handed over to customs. A letter with your customs information is on it's way to you. For further information on customs clearance, please go to .",
    ]) expect(recipientAction(wording), wording).toBe('documents');
    expect(recipientAction('The shipment has been handed over to customs.')).toBeUndefined();
    expect(recipientAction('Die Sendung wurde am 12.11. im Zielland Deutschland dem Zoll übergeben.')).toBeUndefined();
  });

  it('reads nothing into a wording that does not say the recipient must act', () => {
    for (const wording of [
      // Done, or the carrier's own step.
      'Duties and Taxes paid', 'Payment received', 'Tax ID: TAX ID OK', 'Customs document required uploaded',
      'Documents and information required for clearance have been received by the carrier.',
      // Whoever must act is not named, or it may be the sender.
      'Awaiting payment', 'Customs cleared : awaiting payment', 'Waiting for documents', 'Waiting for Invoice', 'Customs document missing',
      'Item held by customs for documents /information', 'Customs charges raised', '境外进口海关留存待验(等待补充文件)',
      // The hold the words speak of is over.
      'Customs requires additional information or documents for clearance. Awaiting information from the customer. / Resolved',
      // A longer wording around an action's is another wording.
      'Your parcel will be released from customs after payment', 'Need to inform recipient\'s CPF/CNPJ again later',
      '', undefined,
    ]) expect(recipientAction(wording), String(wording)).toBeUndefined();
  });

  it('flags only the listed wordings among the carriers\' vocabularies', () => {
    const flagged: string[] = [];
    for (const carrier of readdirSync(CARRIERS).sort()) {
      let records: { entries?: { wording?: string }[] };
      try {
        records = JSON.parse(readFileSync(path.join(CARRIERS, carrier, 'statuses.json'), 'utf8'));
      } catch {
        continue;
      }
      for (const { wording } of records.entries ?? []) {
        const action = recipientAction(wording);
        if (action) flagged.push(`${carrier} ${action}: ${wording}`);
      }
    }
    expect(flagged).toEqual([
      'aliexpress duties: Import customs clearance delay. Customs duties payment requested',
      "aramex documents: The shipment is currently with customs clearance and the customer's documents are required (KYC)",
      'aramex documents: Customs clearance update: The ID/verification papers were unfortunately not accepted New valid KYC documents are required',
      'aramex duties: The shipment is currently under customs clearance process and awaiting duty\\tax payment from the customer',
      'buffalo-ex duties: Customs VAT and duty can be paid now, please pay in time',
      'china-post duties: 需支付税款和/或关税',
      'chronopost-ma duties: Envoi mis à disposition (envois mis à disposition, prévoir règlement taxes douanières)',
      'correios-br tax_id: Necessidade de informar CPF/CNPJ do destinatário',
      'correios-br documents: Necessidade de apresentar documentação ou complementar informação',
      'correios-br duties: Importação autorizada pela autoridade competente - aguardando pagamento',
      'correios-br duties: Aguardando pagamento do despacho postal',
      'dhl documents: This shipment will be handed over the local Customs Office. The consignee will be notified.',
      'dhl-ecommerce duties: DUTY/TAX ASSESSED FOR PACKAGE, AWAITING PAYMENT. PLEASE CHECK YOUR EMAIL FOR PAYMENT OPTIONS.',
      'dhl-express duties: On hold awaiting for payment of shipment related fees',
      'dpd-uk duties: The parcel is currently being held in customs awaiting tax ID or duty payment from the receiver',
      'epost-global duties: Duty &/or tax fees requested',
      'israel-post duties: פריט ההותר ע"י מכס נדרש תשלום מיסים, בדרכו לנקודת המסירה לנמען.',
      'israel-post duties: פריט ההותר ע"י מכס נדרש תשלום מיסים, בדרכו לנקודת המסירה לנמען',
      'jcex documents: Communication with the addressee about the consignment being deposited in interim warehouse - asked to prove the value of the goods.',
      'kazpost duties: Customs payment required',
      'la-poste duties: Les formalités d’importation de votre envoi sont terminées et il sera livré contre paiement de droits et taxes de douane.',
      'la-poste duties: Les formalités d’importation de votre colis sont terminées et il sera livré contre paiement de droits et taxes de douane.',
      'landmark-global duties: Retained at distribution office : awaiting payment - addressee contacted',
      'mailamericas duties: Proceso demorado: Retenido hasta pago de impuestos',
      'maltapost duties: Item held at inbound mail sorting centre. Awaiting payment of charges. Unsuccessful attempt-Recipient notified',
      'omniva duties: Shipment customs payment req reminder',
      'omniva duties: A notification of additional payment for customs declaration has been sent',
      'omniva duties: Reminder of additional payment for a customs declaration',
      'poste-italiane documents: da verifiche presso il Centro di lavorazione Internazionale la documentazione per lo svincolo risulta incompleta. Sarà contattato il destinatario',
      "posti duties: Declare the item and pay Posti's handling fee within 20 days of arrival.",
      "posti duties: Remember to clear customs and pay Posti's processing fee. If some of the customs information is still missing from Customs, customs clearance will only be possible after it is completed. The shipment will be released from the warehouse once customs clearance has been completed.",
      'postnord duties: Import Charge sent to recipient.',
      'royal-mail duties: Held as Customs fee to pay',
      'royal-mail duties: Held as Customs fee to pay',
      'runbail duties: Liberado sem tributação. Aguardando pagamento do despacho postal',
      'runbail duties: Aguardando pagamento do despacho postal',
      'saudi-post documents: Waiting for shipment documents from the customer',
      'saudi-post duties: Waiting for customs payment',
      'shengao duties: 境外进口海关留存待验(等待缴费)',
      'smsa-express duties: Shipment On Hold At Customs - Waiting To Complete Payment To Customs',
      'smsa-express documents: Delivery on Hold - Waiting Customs Info/Invoice Completion',
      'speedpak duties: On hold awaiting for payment of shipment related fees',
      'spring-gds duties: Request for payment sent out',
      'ups documents: Customs requires additional information or documents for clearance. Awaiting information from the customer.',
      'ups duties: Duties or taxes are due on this package.',
      'usps duties: Payment of charges - Item being held, addressee being notified',
    ]);
  });
});
