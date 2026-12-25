import { describe, expect, it } from 'vitest';
import { normalizeCarrierResult, type CarrierResult } from './index.js';

const tidied = (field: keyof CarrierResult, value: string) => normalizeCarrierResult({ [field]: value })[field];

describe('names and addresses in a result', () => {
  it('drops what a form holds where nobody filled a name in, and keeps names that only look like it', () => {
    for (const field of ['sender_name', 'receiver_name', 'receiver_address', 'signed_by', 'courier_name', 'delivery_note', 'pickup_point'] as const) {
      for (const nothing of ['null', 'N/A', '(none)', 'Unknown', 'undefined', '-- not provided --', '???', '***']) {
        expect(tidied(field, nothing), `${field} ${nothing}`).toBeUndefined();
      }
    }
    for (const name of ['Na', 'Nunn Example', 'Nullmeier', '本人', 'З.Э.', 'E---- T----', '李']) expect(tidied('signed_by', name)).toBe(name);
  });

  it("reads a doorstep in the signer's place as where the parcel was left", () => {
    expect(normalizeCarrierResult({ signed_by: '家门口' })).toMatchObject({ delivery_note: '家门口' });
    expect(normalizeCarrierResult({ signed_by: '家门口' })).not.toHaveProperty('signed_by');
    expect(normalizeCarrierResult({ signed_by: '门口', delivery_note: '例楼 2 单元' }).delivery_note).toBe('例楼 2 单元');
    expect(tidied('signed_by', '门口保安')).toBe('门口保安');
  });

  it("drops a sender that is the parcel's kind or the field's heading", () => {
    for (const nobody of ['C2C', 'B2C', 'SHIPPER', 'Sender', 'GB', 'Logistics-1', '.']) expect(tidied('sender_name', nobody)).toBeUndefined();
    expect(tidied('sender_name', 'C2C Example Shop')).toBe('C2C Example Shop');
    expect(tidied('sender_name', '1688')).toBe('1688');
  });

  it("leaves out the phone or the document's number typed beside a person's name", () => {
    expect(tidied('receiver_name', 'EXAMPLE PERSON 000000000000')).toBe('EXAMPLE PERSON');
    expect(tidied('signed_by', 'PESSOA EXEMPLO/00000000000/0000000000')).toBe('PESSOA EXEMPLO');
    expect(tidied('signed_by', 'Pessoa Exemplo CPF: 000.000.000-00')).toBe('Pessoa Exemplo');
    expect(tidied('courier_name', '张三(13800000000)')).toBe('张三');
    expect(tidied('signed_by', '000000000000')).toBeUndefined();
    expect(tidied('courier_name', '0042')).toBeUndefined();
    // Short numbers, and those a firm's own name opens with, belong to it.
    for (const name of ['9999-0000 Québec inc.', 'Example Person, Flat 12', 'Unit 000000 Example Store', 'Person  Example']) expect(tidied('receiver_name', name)).toBe(name);
  });

  it("leaves out the recipient's phone in their address, never a postcode or a house number", () => {
    expect(tidied('receiver_address', '12 Example Street,+000 00 000 0000,\nExampletown')).toBe('12 Example Street\nExampletown');
    expect(tidied('receiver_address', '12 Example Street 00000000000\n99999 Exampletown')).toBe('12 Example Street\n99999 Exampletown');
    expect(tidied('receiver_address', '例市例区例路 12 号 电话：13800000000')).toBe('例市例区例路 12 号');
    for (const address of ['12 Example Street\nExampletown, WV 99999-0000', 'Example Street 12\n0000000000 Exampletown', '000 Example Road, 0000 Exampletown']) {
      expect(tidied('receiver_address', address)).toBe(address);
    }
  });

  it('leaves out an e-mail address beside a name', () => {
    expect(tidied('receiver_name', 'Example Person person@example.com')).toBe('Example Person');
    expect(tidied('sender_name', 'shop@example.com')).toBeUndefined();
    expect(tidied('receiver_address', '12 Example Street\nperson@example.com\nExampletown')).toBe('12 Example Street\nExampletown');
  });

  it('reads a word for the recipient as "Recipient" where somebody signed, and as no name elsewhere', () => {
    for (const word of ['CUSTOMER', 'El mismo', 'Titular', 'destinatário', 'Destinataire', 'Empfänger', 'Empfänger∗in', 'odbiorca', 'Получатель', '客户本人', 'Cliente.']) {
      expect(tidied('signed_by', word), word).toBe('Recipient');
      expect(tidied('receiver_name', word.replace('.', '')), word).toBeUndefined();
    }
    // The apps know these and word them themselves.
    for (const word of ['Self', 'RECIPIENT', '本人', '收件人']) {
      expect(tidied('signed_by', word)).toBe(word);
      expect(tidied('receiver_name', word)).toBeUndefined();
    }
    for (const nobody of ['OK', '已签收', 'Delivered', 'signature', 'NO SIGNATURE']) expect(tidied('signed_by', nobody)).toBeUndefined();
    for (const name of ['Customer Example', 'Cliente Exemplo Ltda', 'Kunde', 'Seal', 'Portaria']) expect(tidied('signed_by', name)).toBe(name);
  });

  it('leaves out an identity number with its letter, before a name or after it', () => {
    for (const numbered of ['Example Person 00000000T', 'Example Person X0000000T', '00000000T Example Person', 'DNI 00000000 Example Person', 'Example Person 00000000-T']) {
      expect(tidied('signed_by', numbered), numbered).toBe('Example Person');
    }
    expect(tidied('signed_by', '00000000T')).toBeUndefined();
    expect(tidied('signed_by', 'Example 00000000 T Person')).toBe('Example T Person');
  });

  it('leaves out the parts of an address nobody filled in', () => {
    expect(tidied('receiver_address', '12 Example Street, null, Exampletown')).toBe('12 Example Street, Exampletown');
    expect(tidied('receiver_address', 'null, 12 Example Street\n-\n00000 Exampletown')).toBe('12 Example Street\n00000 Exampletown');
    expect(tidied('receiver_address', '12 Example Street\n00000 Exampletown, null')).toBe('12 Example Street\n00000 Exampletown');
    expect(tidied('receiver_address', 'null,null')).toBeUndefined();
    for (const address of ['12-14 Example Street, Exampletown', 'Nullstraße 1, 00000 Exampletown', 'Example - Street 1\nExampletown']) expect(tidied('receiver_address', address)).toBe(address);
  });

  it('drops a destination country nobody filled in', () => {
    for (const nothing of ['-', 'N/A', 'null']) expect(tidied('destination_country_name', nothing)).toBeUndefined();
    expect(tidied('destination_country_name', 'Example Islands')).toBe('Example Islands');
  });
});
