/** The people and phones a Kingtrans tenant's staff write into a row, and the row's words without them. */

// A clause that names a person or gives a phone.
const CONTACT = /电话|手机|致电|联系|电联|快递员|派送员|派件员|配送员|业务员|司机|姓名|签收人|代收人|收件人|收货人(?!已)|\d{7,}/u;
// "签收人：Jane Example", as far as the clause goes.
const SIGNER = /(?:签收人|代收人)\s*[:：]\s*([^，,；;。]{1,80})/u;

/** A row's text without the clauses that name a person or give a phone, which the status maps read. */
export function kingtransWording(text: string): string {
  return text.split(/(?<=[，,；;。])/u).filter((clause) => !CONTACT.test(clause)).join('').replace(/^[\s,，;；:：。]+|[\s,，;；:：。]+$/gu, '');
}

/** Who took the parcel, as a row names them, or ''. */
export function kingtransSigner(text: string): string {
  const name = (SIGNER.exec(text)?.[1] ?? '').trim();
  return /\p{L}/u.test(name) && !/^(?:已)?签收$/u.test(name) ? name : '';
}
