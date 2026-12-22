/** JCEX can write 17TRACK's sub-status in place of a scan's words: "InTransit_CustomsProcessing" is "Customs Processing". */
export const subStatusWords = (wording: string): string =>
  wording.replace(/^InTransit_([A-Z][A-Za-z]+)$/, (_, words: string) => words.replace(/(?<=[a-z])(?=[A-Z])/g, ' '));
