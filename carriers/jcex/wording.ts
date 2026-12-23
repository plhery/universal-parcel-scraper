// A mark the delivering partner's feed leaves at the end of its words: "In Transit to Next Facility.;WC;".
const PARTNER_MARK = /(?<=\S)\s*;WC;?$/;

/** A partner's words without the mark after them. */
export const withoutPartnerMark = (wording: string): string => wording.replace(PARTNER_MARK, '');

/** JCEX can write 17TRACK's sub-status in place of a scan's words: "InTransit_CustomsProcessing" is "Customs Processing". */
export const subStatusWords = (wording: string): string =>
  wording.replace(/^InTransit_([A-Z][A-Za-z]+)$/, (_, words: string) => words.replace(/(?<=[a-z])(?=[A-Z])/g, ' '));
